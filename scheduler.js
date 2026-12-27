import * as youtube from "./youtube.js";
import * as x from "./x.js";
import * as instagram from "./instagram.js";
import * as tiktok from "./tiktok.js";
import { cleanText, redactSecrets } from "./guards.js";

export const defaultConnectors = { youtube, x, instagram, tiktok };

/** Per-platform content limits (characters). Conservative public limits. */
export const PLATFORM_LIMITS = Object.freeze({
  x: 280,
  youtube: 5000,
  instagram: 2200,
  tiktok: 2200,
});

const DAY = 24 * 60 * 60 * 1000;

/**
 * Creates an isolated scheduler. The default instance is exported below with
 * the same function names the module always had, so existing imports keep
 * working. A factory makes the queue testable with fake connectors and clocks.
 *
 * NOTE: the queue is still in memory. On serverless hosts (Vercel) it will not
 * survive between invocations; swap `queue` for a database before relying on it.
 */
export function createScheduler({
  connectors = defaultConnectors,
  now = () => Date.now(),
  maxQueue = 500,
  maxHorizonMs = 365 * DAY,
  maxAttempts = 3,
  baseBackoffMs = 30_000,
  postTimeoutMs = 20_000,
  retentionMs = 7 * DAY,
  limits = PLATFORM_LIMITS,
} = {}) {
  const queue = [];
  let nextId = 1;
  let processing = false;
  let timer = null;

  const snapshot = (job) => JSON.parse(JSON.stringify(job));

  function validate({ platforms, content, scheduledFor }) {
    if (!Array.isArray(platforms) || platforms.length === 0) {
      throw new Error("At least one platform is required");
    }
    if (platforms.length > 20 || platforms.some((p) => typeof p !== "string")) {
      throw new Error("platforms must be a list of platform names");
    }
    const unique = [...new Set(platforms)];
    const unknown = unique.filter((p) => !Object.hasOwn(connectors, p));
    if (unknown.length > 0) {
      throw new Error(`Unknown platform(s): ${unknown.map((p) => cleanText(p).slice(0, 40)).join(", ")}`);
    }
    if (typeof content !== "string") throw new Error("Post content is required");
    const text = cleanText(content).trim();
    if (!text) throw new Error("Post content is required");
    for (const platform of unique) {
      const limit = limits[platform];
      if (limit && [...text].length > limit) {
        throw new Error(`Content is too long for ${platform} (${limit} characters maximum)`);
      }
    }
    let when = now();
    if (scheduledFor !== undefined && scheduledFor !== null && scheduledFor !== "") {
      if (typeof scheduledFor !== "string" && typeof scheduledFor !== "number") {
        throw new Error("scheduledFor must be a valid date");
      }
      when = new Date(scheduledFor).getTime();
      if (Number.isNaN(when)) throw new Error("scheduledFor must be a valid date");
      if (when > now() + maxHorizonMs) throw new Error("scheduledFor is too far in the future (one year maximum)");
    }
    return { platforms: unique, content: text, when };
  }

  function evict() {
    const cutoff = now() - retentionMs;
    for (let i = queue.length - 1; i >= 0; i--) {
      const job = queue[i];
      const done = ["posted", "failed", "partial", "cancelled"].includes(job.status);
      if (done && new Date(job.processedAt || job.createdAt).getTime() < cutoff) queue.splice(i, 1);
    }
  }

  function schedulePost(input = {}) {
    const { platforms, content, when } = validate(input);
    evict();
    const open = queue.filter((j) => j.status === "queued" || j.status === "processing").length;
    if (open >= maxQueue) throw new Error("The post queue is full. Try again later.");
    const job = {
      id: nextId++,
      platforms,
      content,
      scheduledFor: new Date(when).toISOString(),
      status: "queued",
      results: {},
      attempts: Object.fromEntries(platforms.map((p) => [p, 0])),
      nextAttemptAt: {},
      createdAt: new Date(now()).toISOString(),
    };
    queue.push(job);
    return snapshot(job);
  }

  function listQueue() {
    return queue.map(snapshot);
  }

  function getJob(id) {
    const job = queue.find((j) => j.id === Number(id));
    return job ? snapshot(job) : null;
  }

  function cancelJob(id) {
    const job = queue.find((j) => j.id === Number(id));
    if (!job) return null;
    if (job.status !== "queued") throw new Error(`Only queued jobs can be cancelled (this job is ${job.status})`);
    job.status = "cancelled";
    job.processedAt = new Date(now()).toISOString();
    return snapshot(job);
  }

  function withTimeout(promise, ms) {
    let handle;
    const timeout = new Promise((_, reject) => {
      handle = setTimeout(() => reject(new Error("Platform request timed out")), ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(handle));
  }

  /**
   * Publishes due jobs. Safe to call concurrently (a second call returns
   * immediately). Each platform keeps its own result and retry state, and a
   * platform that already succeeded is never posted to again.
   */
  async function processQueue() {
    if (processing) return [];
    processing = true;
    const touched = [];
    try {
      const t = now();
      const due = queue.filter(
        (job) => (job.status === "queued" || job.status === "retrying") && new Date(job.scheduledFor).getTime() <= t
      );
      for (const job of due) {
        job.status = "processing";
        for (const platform of job.platforms) {
          if (job.results[platform]?.status === "posted") continue;
          if (job.results[platform]?.status === "failed" && job.results[platform].final) continue;
          const wait = job.nextAttemptAt[platform];
          if (wait && wait > now()) continue;

          const connector = Object.hasOwn(connectors, platform) ? connectors[platform] : null;
          if (!connector || typeof connector.post !== "function") {
            job.results[platform] = { status: "failed", final: true, error: connector ? "Connector does not support posting" : "Unknown platform" };
            continue;
          }
          job.attempts[platform] += 1;
          try {
            const result = await withTimeout(Promise.resolve(connector.post(job.content)), postTimeoutMs);
            job.results[platform] = { status: "posted", result: result || null, postedAt: new Date(now()).toISOString() };
          } catch (error) {
            const final = job.attempts[platform] >= maxAttempts || error?.retryable === false;
            const message = redactSecrets(error?.message || "Unknown error");
            console.error(`[Scheduler] Job ${job.id} -> ${platform} failed (attempt ${job.attempts[platform]}): ${message}`);
            job.results[platform] = { status: "failed", final, error: message, attempts: job.attempts[platform] };
            if (!final) job.nextAttemptAt[platform] = now() + baseBackoffMs * 2 ** (job.attempts[platform] - 1);
          }
        }

        const states = job.platforms.map((p) => job.results[p]);
        const posted = states.filter((r) => r?.status === "posted").length;
        const pending = states.some((r) => !r || (r.status === "failed" && !r.final));
        if (pending) {
          job.status = "retrying";
        } else {
          job.status = posted === job.platforms.length ? "posted" : posted === 0 ? "failed" : "partial";
          job.processedAt = new Date(now()).toISOString();
        }
        touched.push(snapshot(job));
      }
    } finally {
      processing = false;
    }
    return touched;
  }

  function startWorker({ intervalMs = 15_000 } = {}) {
    if (timer) return false;
    timer = setInterval(() => {
      processQueue().catch((error) => console.error("[Scheduler] Worker error:", redactSecrets(error.message)));
    }, intervalMs);
    timer.unref?.();
    return true;
  }

  function stopWorker() {
    if (!timer) return false;
    clearInterval(timer);
    timer = null;
    return true;
  }

  return { schedulePost, listQueue, getJob, cancelJob, processQueue, startWorker, stopWorker };
}

const scheduler = createScheduler();
export const schedulePost = scheduler.schedulePost;
export const listQueue = scheduler.listQueue;
export const getJob = scheduler.getJob;
export const cancelJob = scheduler.cancelJob;
export const processQueue = scheduler.processQueue;
export const startWorker = scheduler.startWorker;
export const stopWorker = scheduler.stopWorker;
