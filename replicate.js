import { Router } from "express";
import { createRateLimiter, redactSecrets } from "./guards.js";

const API_BASE = "https://api.replicate.com/v1";

async function replicateRequest(path) {
  const token = process.env.REPLICATE_API_TOKEN;
  if (!token || token.length < 8) {
    const error = new Error("REPLICATE_API_TOKEN is not configured on the server.");
    error.status = 503;
    throw error;
  }

  const response = await fetch(API_BASE + path, {
    method: "GET",
    headers: {
      Accept: "application/json",
      Authorization: "Bearer " + token,
    },
    signal: AbortSignal.timeout(15000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.detail || data?.error || "Replicate request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

export default {
  name: "Replicate Video",
  version: "0.1.0",
  slug: "replicate",

  routes() {
    const router = Router();
    const readLimit = createRateLimiter({ windowMs: 60_000, max: 10 });

    // Read-only authentication check. GET /account does not create a prediction.
    router.get("/account", readLimit, async (_req, res) => {
      try {
        await replicateRequest("/account");
        res.set("Cache-Control", "no-store");
        return res.json({
          success: true,
          provider: "replicate",
          connected: true,
          generationEnabled: false,
          message: "Replicate API authentication successful. No prediction was created.",
        });
      } catch (error) {
        return res.status(error.status || 502).json({
          success: false,
          provider: "replicate",
          connected: false,
          generationEnabled: false,
          error: redactSecrets(error.message) || "Could not verify Replicate connection.",
        });
      }
    });

    return router;
  },
};
