import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  createRateLimiter,
  requireApiKey,
  createOAuthStateStore,
  createPkcePair,
  cleanText,
  redactSecrets,
  safeEqual,
} from "../guards.js";

function fakeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    set(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
const fakeReq = (headers = {}) => ({ ip: "1.1.1.1", get: (name) => headers[name.toLowerCase()] });

test("rate limiter allows up to max then blocks until the window resets", () => {
  let t = 1000;
  const limiter = createRateLimiter({ windowMs: 1000, max: 2, now: () => t });
  const run = () => { const res = fakeRes(); let nexted = false; limiter(fakeReq(), res, () => { nexted = true; }); return { res, nexted }; };
  assert.equal(run().nexted, true);
  assert.equal(run().nexted, true);
  const blocked = run();
  assert.equal(blocked.nexted, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.ok(Number(blocked.res.headers["Retry-After"]) >= 1);
  t += 1001;
  assert.equal(run().nexted, true);
});

test("rate limiter tracks clients separately and caps memory", () => {
  const limiter = createRateLimiter({ windowMs: 1000, max: 1, maxKeys: 3, keyFn: (req) => req.ip });
  assert.equal(limiter.check("a").allowed, true);
  assert.equal(limiter.check("b").allowed, true);
  assert.equal(limiter.check("c").allowed, true);
  assert.equal(limiter.check("d").allowed, false); // table full: new keys fail closed
  assert.equal(limiter.size(), 3);
});

test("requireApiKey enforces a configured secret", () => {
  const guard = requireApiKey("KEY", { env: { KEY: "s3cret" } });
  const ok = (headers) => { const res = fakeRes(); let nexted = false; guard(fakeReq(headers), res, () => { nexted = true; }); return { res, nexted }; };
  assert.equal(ok({ "x-api-key": "s3cret" }).nexted, true);
  assert.equal(ok({ authorization: "Bearer s3cret" }).nexted, true);
  assert.equal(ok({ "x-api-key": "wrong" }).res.statusCode, 401);
  assert.equal(ok({}).res.statusCode, 401);
});

test("requireApiKey fails closed in production when no secret is set", () => {
  const prod = requireApiKey("KEY", { env: { NODE_ENV: "production" } });
  const res = fakeRes();
  let nexted = false;
  prod(fakeReq(), res, () => { nexted = true; });
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 503);

  for (const env of [{ VERCEL: "1" }, { RENDER: "true" }]) {
    const hosted = requireApiKey("KEY", { env });
    const hostedRes = fakeRes();
    hosted(fakeReq(), hostedRes, () => { nexted = true; });
    assert.equal(hostedRes.statusCode, 503);
  }

  const dev = requireApiKey("KEY", { env: {} });
  dev(fakeReq(), fakeRes(), () => { nexted = true; });
  assert.equal(nexted, true);
});

test("safeEqual compares different lengths without throwing", () => {
  assert.equal(safeEqual("a", "abcdef"), false);
  assert.equal(safeEqual("same", "same"), true);
});

test("PKCE challenge is the S256 hash of the verifier", () => {
  const pair = createPkcePair();
  assert.equal(pair.challenge, crypto.createHash("sha256").update(pair.verifier).digest("base64url"));
  assert.ok(pair.verifier.length >= 43 && pair.verifier.length <= 128);
});

test("oauth state is single-use and bound to its platform", () => {
  const store = createOAuthStateStore();
  const { state } = store.issue("youtube");
  assert.equal(store.consume(state, "x"), null); // wrong platform
  assert.equal(store.consume(state, "youtube"), null); // already consumed by the failed attempt
  const second = store.issue("youtube");
  assert.deepEqual(store.consume(second.state, "youtube"), { verifier: null });
  assert.equal(store.consume(second.state, "youtube"), null);
});

test("oauth state expires and issues a PKCE verifier on request", () => {
  let t = 0;
  const store = createOAuthStateStore({ ttlMs: 1000, now: () => t });
  const issued = store.issue("x", { pkce: true });
  assert.ok(issued.codeChallenge);
  t = 500;
  const record = store.consume(issued.state, "x");
  assert.equal(crypto.createHash("sha256").update(record.verifier).digest("base64url"), issued.codeChallenge);
  const expired = store.issue("x");
  t = 5000;
  assert.equal(store.consume(expired.state, "x"), null);
});

test("oauth state store is size capped and rejects junk", () => {
  const store = createOAuthStateStore({ maxEntries: 2 });
  store.issue("x"); store.issue("x"); store.issue("x");
  assert.equal(store.size(), 2);
  assert.equal(store.consume(undefined, "x"), null);
  assert.equal(store.consume("a".repeat(500), "x"), null);
  assert.equal(store.consume(["x"], "x"), null);
});

test("cleanText strips control and bidi characters but keeps newlines", () => {
  assert.equal(cleanText("a\u0000b\u202Ec\u200Bd\ne\tf"), "abcd\ne\tf");
  assert.equal(cleanText(null), "");
});

test("redactSecrets hides keys, bearer tokens and OAuth query secrets", () => {
  const out = redactSecrets("bad key sk-abcdef123456 and Bearer abcdefghijkl1234 at /cb?code=SECRET&state=1&client_secret=zzz");
  assert.ok(!out.includes("abcdef123456"));
  assert.ok(!out.includes("abcdefghijkl1234"));
  assert.ok(!out.includes("SECRET"));
  assert.ok(!out.includes("zzz"));
  assert.ok(out.includes("state=1"));
});
