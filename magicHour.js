import { Router } from "express";
import { createRateLimiter, redactSecrets } from "./guards.js";

const API_BASE = "https://api.magichour.ai/v1";

async function magicHourRequest(path) {
  const apiKey = process.env.MAGIC_HOUR_API_KEY;
  if (!apiKey || apiKey.length < 8) {
    const error = new Error("MAGIC_HOUR_API_KEY is not configured on the server.");
    error.status = 503;
    throw error;
  }

  const response = await fetch(API_BASE + path, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + apiKey,
    },
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.message || data?.error?.message || "Magic Hour request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

export default {
  name: "Magic Hour",
  version: "0.1.0",
  slug: "magic-hour",

  routes() {
    const router = Router();
    const readLimit = createRateLimiter({ windowMs: 60_000, max: 20 });

    // Read-only account check. It does not create a job or consume credits.
    // Only the balance and tier are returned; account email and identifiers stay private.
    router.get("/account", readLimit, async (_req, res) => {
      try {
        const account = await magicHourRequest("/account");
        res.set("Cache-Control", "no-store");
        return res.json({
          success: true,
          provider: "magic-hour",
          connected: true,
          credits: Number.isFinite(account.credits) ? account.credits : null,
          tier: typeof account.tier === "string" ? account.tier : null,
        });
      } catch (error) {
        return res.status(error.status || 502).json({
          success: false,
          connected: false,
          error: redactSecrets(error.message) || "Could not verify Magic Hour connection.",
        });
      }
    });

    // Estimates are read-only and never submit a generation job.
    router.get("/estimate", readLimit, async (req, res) => {
      const seconds = Number(req.query.end_seconds ?? 5);
      const resolution = String(req.query.resolution ?? "480p");
      const model = String(req.query.model ?? "ltx-2.5");
      const audio = String(req.query.audio ?? "false").toLowerCase();

      if (!Number.isFinite(seconds) || seconds < 1 || seconds > 60) {
        return res.status(400).json({ success: false, error: "end_seconds must be between 1 and 60." });
      }
      if (!["480p", "720p", "1080p"].includes(resolution)) {
        return res.status(400).json({ success: false, error: "Unsupported resolution." });
      }
      if (!["true", "false"].includes(audio)) {
        return res.status(400).json({ success: false, error: "audio must be true or false." });
      }
      if (!/^[a-z0-9.-]{2,50}$/i.test(model)) {
        return res.status(400).json({ success: false, error: "Invalid model." });
      }

      const params = new URLSearchParams({
        tool: "text-to-video",
        end_seconds: String(seconds),
        model,
        resolution,
        audio,
      });

      try {
        const estimate = await magicHourRequest("/estimate/video?" + params.toString());
        res.set("Cache-Control", "no-store");
        return res.json({
          success: true,
          provider: "magic-hour",
          model,
          durationSeconds: seconds,
          resolution,
          audio: audio === "true",
          estimatedCredits: Number.isFinite(estimate.estimated_credits) ? estimate.estimated_credits : null,
        });
      } catch (error) {
        return res.status(error.status || 502).json({
          success: false,
          error: redactSecrets(error.message) || "Could not estimate video credits.",
        });
      }
    });

    return router;
  },
};
