import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import socialSync from "../socialSync.js";

let server;
let base;
const realFetch = globalThis.fetch;
const ENV_KEYS = [
  "NODE_ENV", "SOCIAL_SYNC_API_KEY",
  "YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REDIRECT_URI",
  "X_CLIENT_ID", "X_REDIRECT_URI",
];

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/social-sync", socialSync.routes());
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  base = `http://127.0.0.1:${server.address().port}/api/social-sync`;
});

after(() => server.close());

beforeEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  globalThis.fetch = realFetch;
});

const call = async (path, init = {}) => {
  const res = await realFetch(base + path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers || {}) },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  return { status: res.status, body: await res.json(), headers: res.headers };
};

test("lists platforms with configuration state and no secrets", async () => {
  process.env.YOUTUBE_CLIENT_ID = "id";
  process.env.YOUTUBE_CLIENT_SECRET = "very-secret-value";
  process.env.YOUTUBE_REDIRECT_URI = "https://app.test/cb";
  const { status, body, headers } = await call("/platforms");
  assert.equal(status, 200);
  assert.equal(headers.get("cache-control"), "no-store");
  assert.equal(body.platforms.find((p) => p.id === "youtube").configured, true);
  assert.equal(body.platforms.find((p) => p.id === "x").configured, false);
  assert.ok(!JSON.stringify(body).includes("very-secret-value"));
});

test("connect: unknown platform is 404 and prototype keys are not platforms", async () => {
  assert.equal((await call("/connect/myspace")).status, 404);
  assert.equal((await call("/connect/__proto__")).status, 404);
  assert.equal((await call("/connect/constructor")).status, 404);
});

test("connect: unconfigured platform gives a clean 503 without env var names", async () => {
  const { status, body } = await call("/connect/youtube");
  assert.equal(status, 503);
  assert.ok(!JSON.stringify(body).includes("YOUTUBE_CLIENT_ID"));
});

test("connect: youtube returns an auth URL carrying a state value", async () => {
  process.env.YOUTUBE_CLIENT_ID = "id";
  process.env.YOUTUBE_CLIENT_SECRET = "secret";
  process.env.YOUTUBE_REDIRECT_URI = "https://app.test/cb";
  const { status, body } = await call("/connect/youtube");
  assert.equal(status, 200);
  const url = new URL(body.authUrl);
  assert.equal(url.searchParams.get("state"), body.state);
  assert.equal(url.searchParams.get("client_id"), "id");
});

test("connect: x uses PKCE", async () => {
  process.env.X_CLIENT_ID = "xid";
  process.env.X_REDIRECT_URI = "https://app.test/cb";
  const { status, body } = await call("/connect/x");
  assert.equal(status, 200);
  const url = new URL(body.authUrl);
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.ok(url.searchParams.get("code_challenge").length >= 40);
  assert.equal(url.searchParams.get("state"), body.state);
});

test("callback rejects missing code, unknown state and replayed state", async () => {
  assert.equal((await call("/callback/youtube")).status, 400);
  assert.equal((await call("/callback/youtube?code=abc&state=forged")).status, 400);
  assert.equal((await call("/callback/myspace?code=abc&state=forged")).status, 404);
  assert.equal((await call("/callback/youtube?error=access_denied&state=x")).status, 400);
});

test("callback completes the exchange once, keeps tokens private and rejects replays", async () => {
  process.env.YOUTUBE_CLIENT_ID = "id";
  process.env.YOUTUBE_CLIENT_SECRET = "secret";
  process.env.YOUTUBE_REDIRECT_URI = "https://app.test/cb";
  const { body: start } = await call("/connect/youtube");

  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify({ access_token: "ACCESS-TOKEN-123", refresh_token: "REFRESH-456", expires_in: 3600 }), { status: 200 });
    }
    return realFetch(url, init);
  };

  const done = await call(`/callback/youtube?code=good-code&state=${start.state}`);
  assert.equal(done.status, 200);
  assert.equal(done.body.connected, true);
  assert.ok(!JSON.stringify(done.body).includes("ACCESS-TOKEN-123"));

  const replay = await call(`/callback/youtube?code=good-code&state=${start.state}`);
  assert.equal(replay.status, 400);

  const platforms = await call("/platforms");
  assert.equal(platforms.body.platforms.find((p) => p.id === "youtube").connected, true);
  assert.ok(!JSON.stringify(platforms.body).includes("REFRESH-456"));
});

test("callback failure is generic and does not leak provider details", async () => {
  process.env.YOUTUBE_CLIENT_ID = "id";
  process.env.YOUTUBE_CLIENT_SECRET = "secret";
  process.env.YOUTUBE_REDIRECT_URI = "https://app.test/cb";
  const { body: start } = await call("/connect/youtube");
  globalThis.fetch = async (url, init) =>
    String(url).startsWith("https://oauth2.googleapis.com/token")
      ? new Response(JSON.stringify({ error: "invalid_grant", error_description: "Bad client_secret=secret" }), { status: 400 })
      : realFetch(url, init);
  const { status, body } = await call(`/callback/youtube?code=c&state=${start.state}`);
  assert.equal(status, 400);
  assert.ok(!JSON.stringify(body).includes("client_secret"));
});

test("post: production without a configured key is refused", async () => {
  process.env.NODE_ENV = "production";
  const { status } = await call("/post", { method: "POST", body: { platforms: ["x"], content: "hi" } });
  assert.equal(status, 503);
});

test("post: wrong or missing key is 401, correct key queues the post", async () => {
  process.env.SOCIAL_SYNC_API_KEY = "k-123";
  const payload = { platforms: ["x"], content: "launch day", scheduledFor: new Date(Date.now() + 3600_000).toISOString() };
  assert.equal((await call("/post", { method: "POST", body: payload })).status, 401);
  assert.equal((await call("/post", { method: "POST", body: payload, headers: { "x-api-key": "nope" } })).status, 401);
  const ok = await call("/post", { method: "POST", body: payload, headers: { "x-api-key": "k-123" } });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.queued.status, "queued");

  const queue = await call("/queue");
  assert.ok(queue.body.queue.some((j) => j.id === ok.body.queued.id));

  const cancelled = await call(`/queue/${ok.body.queued.id}`, { method: "DELETE", headers: { "x-api-key": "k-123" } });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.cancelled.status, "cancelled");
  assert.equal((await call(`/queue/${ok.body.queued.id}`, { method: "DELETE", headers: { "x-api-key": "k-123" } })).status, 409);
  assert.equal((await call("/queue/99999", { method: "DELETE", headers: { "x-api-key": "k-123" } })).status, 404);
});

test("post: validation problems are 400, not 500", async () => {
  const bad = [
    {},
    { platforms: "x", content: "hi" },
    { platforms: ["x"] },
    { platforms: ["myspace"], content: "hi" },
    { platforms: ["x"], content: "a".repeat(300) },
    { platforms: ["x"], content: "hi", scheduledFor: "garbage" },
  ];
  for (const body of bad) {
    const res = await call("/post", { method: "POST", body });
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.success, false);
  }
});

test("trends and disconnect behave for known and unknown platforms", async () => {
  assert.deepEqual((await call("/trends/x")).body.trends, []);
  assert.equal((await call("/trends/nope")).status, 404);
  assert.equal((await call("/connect/nope", { method: "DELETE" })).status, 404);
  const gone = await call("/connect/youtube", { method: "DELETE" });
  assert.equal(gone.status, 200);
});
