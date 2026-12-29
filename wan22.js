import { Router } from "express";
import { createRateLimiter, redactSecrets, requireApiKey } from "./guards.js";

const API_BASE = "https://api.runpod.io/v2";

async function runpodRequest(path) {
  const apiKey = process.env.RUNPOD_API_KEY;
  if (!apiKey || apiKey.length < 8) {
    const error = new Error("RUNPOD_API_KEY is not configured on the server.");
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
    const error = new Error(data?.detail || data?.message || data?.title || "RunPod request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

function safeError(error) {
  return redactSecrets(error?.message) || "RunPod request failed.";
}

export default {
  name: "Wan 2.2 Hosting",
  version: "0.1.0",
  slug: "wan22",

  routes() {
    const router = Router();
    const readLimit = createRateLimiter({ windowMs: 60_000, max: 20 });
    const adminLimit = createRateLimiter({ windowMs: 60_000, max: 10 });
    const adminOnly = requireApiKey("WAN22_ADMIN_TOKEN");

    // Safe, non-secret readiness status. Hosting remains deliberately disabled.
    router.get("/status", readLimit, (_req, res) => {
      const runpodConfigured = Boolean(process.env.RUNPOD_API_KEY && process.env.RUNPOD_API_KEY.length >= 8);
      const adminConfigured = Boolean(process.env.WAN22_ADMIN_TOKEN && process.env.WAN22_ADMIN_TOKEN.length >= 24);
      res.set("Cache-Control", "no-store");
      return res.json({
        success: true,
        provider: "runpod",
        model: "Wan 2.2",
        integration: runpodConfigured && adminConfigured ? "configured" : "awaiting-credentials",
        runpodConfigured,
        adminControlConfigured: adminConfigured,
        hostingEnabled: false,
        deploymentCreated: false,
        billingActionsEnabled: false,
        message: "Wan 2.2 hosting is not deployed. No GPU is running and no hosting charges are being initiated.",
      });
    });

    // Admin-only read of prepaid RunPod account balance. No billing or deployment writes.
    router.get("/admin/billing", adminLimit, adminOnly, async (_req, res) => {
      try {
        const billing = await runpodRequest("/billing/balance");
        res.set("Cache-Control", "no-store");
        return res.json({
          success: true,
          balanceAmount: Number.isFinite(billing.balanceAmount) ? billing.balanceAmount : null,
          billingMode: typeof billing.billingMode === "string" ? billing.billingMode : null,
        });
      } catch (error) {
        return res.status(error.status || 502).json({ success: false, error: safeError(error) });
      }
    });

    // Admin-only read of GPU catalog. This does not reserve or rent hardware.
    router.get("/admin/gpus", adminLimit, adminOnly, async (_req, res) => {
      try {
        const catalog = await runpodRequest("/catalog/gpus");
        const items = Array.isArray(catalog) ? catalog : Array.isArray(catalog?.items) ? catalog.items : [];
        return res.json({
          success: true,
          gpus: items.map((gpu) => ({
            id: gpu.id ?? null,
            displayName: gpu.displayName ?? gpu.name ?? null,
            memoryInGb: gpu.memoryInGb ?? gpu.memory ?? null,
            pricePerHour: gpu.pricePerHour ?? null,
            available: gpu.available ?? null,
            pool: gpu.pool ?? null,
          })),
        });
      } catch (error) {
        return res.status(error.status || 502).json({ success: false, error: safeError(error) });
      }
    });

    return router;
  },
};
