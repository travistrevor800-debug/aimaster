import { Router } from "express";
import eventBus from "./eventBus.js";
import * as youtube from "./youtube.js";
import * as x from "./x.js";
import * as instagram from "./instagram.js";
import * as tiktok from "./tiktok.js";
import {
  schedulePost,
  listQueue,
  cancelJob,
  processQueue,
  startWorker,
  stopWorker,
} from "./scheduler.js";
import {
  createRateLimiter,
  createOAuthStateStore,
  requireApiKey,
  redactSecrets,
} from "./guards.js";

const connectors = { youtube, x, instagram, tiktok };

/** Environment variables each platform needs (names only; values are never exposed). */
const PLATFORM_ENV = Object.freeze({
  youtube: ["YOUTUBE_CLIENT_ID", "YOUTUBE_CLIENT_SECRET", "YOUTUBE_REDIRECT_URI"],
  x: ["X_CLIENT_ID", "X_REDIRECT_URI"],
  instagram: ["INSTAGRAM_CLIENT_ID", "INSTAGRAM_CLIENT_SECRET", "INSTAGRAM_REDIRECT_URI"],
  tiktok: ["TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET", "TIKTOK_REDIRECT_URI"],
});
const PKCE_PLATFORMS = new Set(["x"]);

const oauthStates = createOAuthStateStore();

/**
 * Tokens obtained from OAuth callbacks. In memory only and never returned by
 * any route. This is deliberately volatile: persist them (encrypted) before
 * enabling real publishing on a multi-instance or serverless deployment.
 */
const tokenVault = new Map();

function getConnector(name) {
  return Object.hasOwn(connectors, name) ? connectors[name] : null;
}

function isConfigured(platform) {
  return PLATFORM_ENV[platform].every((name) => Boolean(process.env[name]));
}

function fail(res, status, error) {
  return res.status(status).json({ success: false, error });
}

export default {
  name: "Social Sync",
  version: "0.2.0",
  slug: "social-sync",

  navEntry: {
    icon: "📡",
    label: "Social Sync",
    path: "/social-sync",
  },

  routes() {
    const router = Router();
    const readLimit = createRateLimiter({ windowMs: 60_000, max: 120 });
    const writeLimit = createRateLimiter({ windowMs: 60_000, max: 20 });
    const oauthLimit = createRateLimiter({ windowMs: 60_000, max: 15 });
    const requireKey = requireApiKey("SOCIAL_SYNC_API_KEY");

    router.use((_req, res, next) => {
      res.set("Cache-Control", "no-store");
      next();
    });

    // Which platforms exist, whether the server is configured for them, and
    // whether an account is connected. No secrets or tokens are returned.
    router.get("/platforms", readLimit, (_req, res) => {
      res.json({
        success: true,
        platforms: Object.keys(connectors).map((id) => ({
          id,
          configured: isConfigured(id),
          connected: tokenVault.has(id),
          canPost: false, // flips once a connector implements real publishing
        })),
      });
    });

    // Start the OAuth flow. Returns the authorisation URL for the client to open.
    router.get("/connect/:platform", oauthLimit, (req, res) => {
      const platform = req.params.platform;
      const connector = getConnector(platform);
      if (!connector) return fail(res, 404, "Unknown platform");
      if (!isConfigured(platform)) {
        return fail(res, 503, `${platform} is not configured on this server yet.`);
      }
      try {
        const { state, codeChallenge } = oauthStates.issue(platform, { pkce: PKCE_PLATFORMS.has(platform) });
        const authUrl = connector.getAuthUrl({ state, codeChallenge });
        return res.json({ success: true, platform, authUrl, state });
      } catch (error) {
        console.error(`[Social Sync] connect ${platform}:`, redactSecrets(error.message));
        return fail(res, 503, `Could not start the ${platform} connection.`);
      }
    });

    // OAuth redirect target: validates state (CSRF) and exchanges the code.
    router.get("/callback/:platform", oauthLimit, async (req, res) => {
      const platform = req.params.platform;
      const connector = getConnector(platform);
      if (!connector) return fail(res, 404, "Unknown platform");
      const { code, state, error: providerError } = req.query;
      if (providerError) return fail(res, 400, "The platform reported that authorisation was not granted.");
      if (typeof code !== "string" || !code || code.length > 2048) return fail(res, 400, "Missing authorisation code.");
      const record = oauthStates.consume(state, platform);
      if (!record) return fail(res, 400, "Invalid or expired state. Start the connection again.");
      try {
        const tokens = await connector.handleCallback(code, { codeVerifier: record.verifier });
        tokenVault.set(platform, { tokens, connectedAt: new Date().toISOString() });
        eventBus.emit("social:connected", { platform });
        return res.json({ success: true, platform, connected: true });
      } catch (error) {
        console.error(`[Social Sync] callback ${platform}:`, redactSecrets(error.message));
        return fail(res, 400, `Could not complete the ${platform} connection.`);
      }
    });

    router.delete("/connect/:platform", writeLimit, requireKey, (req, res) => {
      if (!getConnector(req.params.platform)) return fail(res, 404, "Unknown platform");
      const removed = tokenVault.delete(req.params.platform);
      return res.json({ success: true, platform: req.params.platform, disconnected: removed });
    });

    router.get("/trends/:platform", readLimit, async (req, res) => {
      const connector = getConnector(req.params.platform);
      if (!connector) return fail(res, 404, "Unknown platform");
      try {
        const trends = typeof connector.getTrends === "function" ? await connector.getTrends() : [];
        return res.json({ success: true, platform: req.params.platform, trends });
      } catch (error) {
        console.error(`[Social Sync] trends ${req.params.platform}:`, redactSecrets(error.message));
        return fail(res, 502, "Failed to retrieve trends");
      }
    });

    // Queue a post for one or more platforms.
    router.post("/post", writeLimit, requireKey, (req, res) => {
      const { platforms, content, scheduledFor } = req.body || {};
      try {
        const job = schedulePost({ platforms, content, scheduledFor });
        return res.status(201).json({ success: true, queued: job });
      } catch (error) {
        const message = redactSecrets(error.message);
        const full = /queue is full/i.test(message);
        if (full) console.error("[Social Sync] queue full");
        return fail(res, full ? 429 : 400, message);
      }
    });

    router.get("/queue", readLimit, (_req, res) => {
      res.json({ success: true, queue: listQueue() });
    });

    router.delete("/queue/:id", writeLimit, requireKey, (req, res) => {
      try {
        const job = cancelJob(req.params.id);
        if (!job) return fail(res, 404, "Job not found");
        return res.json({ success: true, cancelled: job });
      } catch (error) {
        return fail(res, 409, redactSecrets(error.message));
      }
    });

    // Manual trigger for hosts where a background worker cannot run (serverless / cron).
    router.post("/process", writeLimit, requireKey, async (_req, res) => {
      try {
        const processed = await processQueue();
        return res.json({ success: true, processed });
      } catch (error) {
        console.error("[Social Sync] process:", redactSecrets(error.message));
        return fail(res, 500, "Queue processing failed");
      }
    });

    // Last line of defence: never leak stack traces or HTML from this router.
    router.use((error, _req, res, _next) => {
      console.error("[Social Sync] Unhandled error:", redactSecrets(error?.message));
      fail(res, 500, "Internal error");
    });

    return router;
  },

  async start() {
    // The background worker only makes sense on a long-lived server.
    if (process.env.SOCIAL_SYNC_WORKER === "1") {
      startWorker();
      console.log("Social Sync worker started.");
    }
    console.log("Social Sync module ready. Connectors are currently stubs: no post is published yet.");
    eventBus.emit("module:ready", { module: "social-sync", version: "0.2.0" });
  },

  async stop() {
    stopWorker();
  },
};
