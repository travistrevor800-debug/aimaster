import test from "node:test";
import assert from "node:assert/strict";
import { createScheduler } from "../scheduler.js";

function setup(overrides = {}, connectorOverrides = {}) {
  const clock = { t: Date.UTC(2026, 11, 22, 12, 0, 0) };
  const calls = [];
  const ok = (name) => async (content) => { calls.push([name, content]); return { success: true, postUrl: `https://${name}.test/1` }; };
  const connectors = { x: { post: ok("x") }, youtube: { post: ok("youtube") }, ...connectorOverrides };
  const scheduler = createScheduler({ connectors, now: () => clock.t, baseBackoffMs: 1000, maxAttempts: 3, postTimeoutMs: 50, ...overrides });
  return { scheduler, clock, calls };
}

test("posts a due job to every platform", async () => {
  const { scheduler, calls } = setup();
  const job = scheduler.schedulePost({ platforms: ["x", "youtube", "x"], content: "  hello  " });
  assert.deepEqual(job.platforms, ["x", "youtube"]); // de-duplicated
  assert.equal(job.content, "hello");
  const done = await scheduler.processQueue();
  assert.equal(done[0].status, "posted");
  assert.equal(calls.length, 2);
});

test("future jobs wait until they are due", async () => {
  const { scheduler, clock, calls } = setup();
  scheduler.schedulePost({ platforms: ["x"], content: "later", scheduledFor: new Date(clock.t + 60_000).toISOString() });
  assert.deepEqual(await scheduler.processQueue(), []);
  clock.t += 61_000;
  assert.equal((await scheduler.processQueue())[0].status, "posted");
  assert.equal(calls.length, 1);
});

test("input validation", () => {
  const { scheduler, clock } = setup();
  assert.throws(() => scheduler.schedulePost({ platforms: [], content: "a" }), /platform/i);
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: "   " }), /content/i);
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: 5 }), /content/i);
  assert.throws(() => scheduler.schedulePost({ platforms: ["myspace"], content: "a" }), /Unknown platform/);
  assert.throws(() => scheduler.schedulePost({ platforms: ["__proto__"], content: "a" }), /Unknown platform/);
  assert.throws(() => scheduler.schedulePost({ platforms: ["constructor"], content: "a" }), /Unknown platform/);
  assert.throws(() => scheduler.schedulePost({ platforms: [{}], content: "a" }), /platform/i);
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: "a", scheduledFor: "nonsense" }), /valid date/);
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: "a", scheduledFor: { a: 1 } }), /valid date/);
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: "a", scheduledFor: new Date(clock.t + 400 * 86400000).toISOString() }), /too far/);
});

test("platform length limits are enforced, counting characters not bytes", () => {
  const { scheduler } = setup();
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: "a".repeat(281) }), /too long for x/);
  assert.doesNotThrow(() => scheduler.schedulePost({ platforms: ["x"], content: "😀".repeat(280) }));
  assert.doesNotThrow(() => scheduler.schedulePost({ platforms: ["youtube"], content: "a".repeat(281) }));
});

test("control characters are stripped from content", () => {
  const { scheduler } = setup();
  assert.equal(scheduler.schedulePost({ platforms: ["x"], content: "hi\u0000 there\u202E" }).content, "hi there");
});

test("failed platforms retry with exponential backoff and then succeed", async () => {
  let attempts = 0;
  const { scheduler, clock } = setup({}, {
    x: { post: async () => { attempts += 1; if (attempts < 3) throw new Error("temporary outage"); return { success: true }; } },
  });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });

  let [job] = await scheduler.processQueue();
  assert.equal(job.status, "retrying");
  assert.equal(job.results.x.status, "failed");

  await scheduler.processQueue(); // still inside the backoff window: no new attempt
  assert.equal(attempts, 1);

  clock.t += 1001; // first backoff = 1s
  [job] = await scheduler.processQueue();
  assert.equal(attempts, 2);
  assert.equal(job.status, "retrying");

  clock.t += 1500; // second backoff = 2s, not yet elapsed
  await scheduler.processQueue();
  assert.equal(attempts, 2);
  clock.t += 600;
  [job] = await scheduler.processQueue();
  assert.equal(attempts, 3);
  assert.equal(job.status, "posted");
});

test("gives up after maxAttempts and reports failed", async () => {
  const { scheduler, clock } = setup({}, { x: { post: async () => { throw new Error("nope"); } } });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  for (let i = 0; i < 6; i++) { await scheduler.processQueue(); clock.t += 10_000; }
  const final = scheduler.listQueue()[0];
  assert.equal(final.status, "failed");
  assert.equal(final.results.x.final, true);
  assert.equal(final.attempts.x, 3);
});

test("non-retryable errors fail immediately", async () => {
  const { scheduler } = setup({}, { x: { post: async () => { const e = new Error("bad token"); e.retryable = false; throw e; } } });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  const [job] = await scheduler.processQueue();
  assert.equal(job.status, "failed");
});

test("a platform that already posted is never posted to again", async () => {
  let yt = 0, x = 0;
  const { scheduler, clock } = setup({}, {
    youtube: { post: async () => { yt += 1; return { ok: true }; } },
    x: { post: async () => { x += 1; if (x === 1) throw new Error("blip"); return { ok: true }; } },
  });
  scheduler.schedulePost({ platforms: ["youtube", "x"], content: "hi" });
  let [job] = await scheduler.processQueue();
  assert.equal(job.status, "retrying");
  clock.t += 1500;
  [job] = await scheduler.processQueue();
  assert.equal(job.status, "posted");
  assert.equal(yt, 1);
  assert.equal(x, 2);
});

test("mixed final outcomes are reported as partial", async () => {
  const { scheduler } = setup({ maxAttempts: 1 }, { x: { post: async () => { throw new Error("denied"); } } });
  scheduler.schedulePost({ platforms: ["youtube", "x"], content: "hi" });
  const [job] = await scheduler.processQueue();
  assert.equal(job.status, "partial");
  assert.equal(job.results.youtube.status, "posted");
  assert.equal(job.results.x.status, "failed");
});

test("hung connectors time out instead of blocking the queue", async () => {
  const { scheduler } = setup({ maxAttempts: 1, postTimeoutMs: 20 }, { x: { post: () => new Promise(() => {}) } });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  const [job] = await scheduler.processQueue();
  assert.equal(job.status, "failed");
  assert.match(job.results.x.error, /timed out/);
});

test("secrets in connector errors are redacted from results", async () => {
  const { scheduler } = setup({ maxAttempts: 1 }, { x: { post: async () => { throw new Error("failed with Bearer abcdefghijkl1234"); } } });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  const [job] = await scheduler.processQueue();
  assert.ok(!job.results.x.error.includes("abcdefghijkl1234"));
});

test("connectors without post() fail cleanly", async () => {
  const { scheduler } = setup({}, { x: {} });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  const [job] = await scheduler.processQueue();
  assert.equal(job.status, "failed");
  assert.match(job.results.x.error, /does not support posting/);
});

test("overlapping processQueue calls do not double-post", async () => {
  let n = 0;
  const { scheduler } = setup({}, { x: { post: async () => { n += 1; await new Promise((r) => setTimeout(r, 10)); return {}; } } });
  scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  await Promise.all([scheduler.processQueue(), scheduler.processQueue(), scheduler.processQueue()]);
  assert.equal(n, 1);
});

test("queued jobs can be cancelled and are then skipped", async () => {
  const { scheduler, calls } = setup();
  const { id } = scheduler.schedulePost({ platforms: ["x"], content: "hi" });
  assert.equal(scheduler.cancelJob(id).status, "cancelled");
  assert.deepEqual(await scheduler.processQueue(), []);
  assert.equal(calls.length, 0);
  assert.throws(() => scheduler.cancelJob(id), /Only queued/);
  assert.equal(scheduler.cancelJob(999), null);
});

test("queue is bounded and listQueue returns copies", () => {
  const { scheduler } = setup({ maxQueue: 2 });
  scheduler.schedulePost({ platforms: ["x"], content: "1" });
  scheduler.schedulePost({ platforms: ["x"], content: "2" });
  assert.throws(() => scheduler.schedulePost({ platforms: ["x"], content: "3" }), /queue is full/);
  const list = scheduler.listQueue();
  list[0].content = "tampered";
  list.pop();
  assert.equal(scheduler.listQueue()[0].content, "1");
  assert.equal(scheduler.listQueue().length, 2);
});

test("finished jobs are evicted after the retention window", async () => {
  const { scheduler, clock } = setup({ retentionMs: 1000 });
  scheduler.schedulePost({ platforms: ["x"], content: "old" });
  await scheduler.processQueue();
  clock.t += 5000;
  scheduler.schedulePost({ platforms: ["x"], content: "new" });
  assert.deepEqual(scheduler.listQueue().map((j) => j.content), ["new"]);
});

test("worker starts once and stops cleanly", () => {
  const { scheduler } = setup();
  assert.equal(scheduler.startWorker({ intervalMs: 100000 }), true);
  assert.equal(scheduler.startWorker({ intervalMs: 100000 }), false);
  assert.equal(scheduler.stopWorker(), true);
  assert.equal(scheduler.stopWorker(), false);
});
