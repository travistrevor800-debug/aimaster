import { Router } from "express";
import OpenAI from "openai";
import eventBus from "./eventBus.js";
import { providerCatalog, generateWithProvider } from "./providerAdapters.js";
import { assessTask, buildPlannerPrompt, parseTaskPlan } from "./agentEngine.js";
import { securityToolCatalog, buildSecurityReport } from "./securityWorkbench.js";
import { createRateLimiter, redactSecrets } from "./guards.js";

const MAX_PROMPT_LENGTH = 32_000;

export default {
  name: "AI Workspace",
  version: "0.4.0",
  slug: "ai",

  navEntry: {
    icon: "🤖",
    label: "AI Workspace",
    path: "/ai",
  },

  routes() {
    const router = Router();
    // Provider tests, planning and generation spend the caller's (or the server's)
    // credits, so cap how fast any one client can use them.
    const modelLimit = createRateLimiter({ windowMs: 60_000, max: 40 });

    router.get("/security/tools", (_req, res) => {
      res.set("Cache-Control", "no-store");
      return res.json({ success: true, tools: securityToolCatalog });
    });

    router.post("/security/report", (req, res) => {
      try {
        const markdown = buildSecurityReport(req.body || {});
        res.set("Cache-Control", "no-store");
        return res.json({ success: true, format: "markdown", report: markdown });
      } catch (error) {
        return res.status(400).json({ success: false, error: error.message || "Report could not be prepared." });
      }
    });

    router.get("/providers", (_req, res) => {
      res.set("Cache-Control", "no-store");
      res.json({ success: true, providers: providerCatalog() });
    });

    router.post("/agent/plan", modelLimit, async (req, res) => {
      try {
        const { prompt, provider, apiKey, model } = req.body || {};
        const assessment = assessTask(prompt);
        if (!assessment.allowed) {
          return res.status(403).json({ success: false, error: assessment.reason });
        }
        if (!provider || (!apiKey && !(provider === "openrouter" && process.env.OPENROUTER_API_KEY))) {
          return res.status(400).json({ success: false, error: "Connect an AI provider before asking BUTCHERAI to plan tasks. OpenRouter can use the server connection when configured." });
        }
        const generated = await generateWithProvider({
          provider, apiKey, model, prompt: buildPlannerPrompt(prompt.trim())
        });
        const plan = parseTaskPlan(generated.content);
        plan.requiresAuthorisation = plan.requiresAuthorisation || assessment.requiresAuthorisation;
        res.set("Cache-Control", "no-store");
        return res.json({
          success: true,
          provider: generated.provider,
          model: generated.model,
          plan,
          execution: { available: false, message: "No command has been executed. A separately authenticated, isolated lab runner must be connected before execution is enabled." }
        });
      } catch (error) {
        return res.status(error.status || 400).json({ success: false, error: redactSecrets(error.message) || "Task planning failed." });
      }
    });

    router.post("/providers/test", modelLimit, async (req, res) => {
      try {
        const { provider, apiKey, model } = req.body || {};
        const result = await generateWithProvider({ provider, apiKey, model, prompt: "Reply with exactly: BUTCHERAI connection successful." });
        res.set("Cache-Control", "no-store");
        return res.json({ success: true, provider: result.provider, model: result.model, message: "Connection successful." });
      } catch (error) {
        return res.status(error.status || 400).json({ success: false, error: redactSecrets(error.message) || "Connection test failed." });
      }
    });

    router.post("/generate", modelLimit, async (req, res) => {
      try {
        const { prompt, type = "text", provider, apiKey: providerApiKey, model } = req.body || {};

        // =========================
        // VALIDATION
        // =========================

        if (!prompt || typeof prompt !== "string") {
          return res.status(400).json({
            success: false,
            error: "prompt is required",
          });
        }

        if (prompt.length > MAX_PROMPT_LENGTH) {
          return res.status(413).json({
            success: false,
            error: `prompt must be ${MAX_PROMPT_LENGTH} characters or fewer`,
          });
        }

        const supportedTypes = [
          "text",
          "audio",
          "video",
          "image",
        ];

        if (!supportedTypes.includes(type)) {
          return res.status(400).json({
            success: false,
            error: "Unsupported output type",
            supportedTypes,
          });
        }

        // In free mode, all text requests use the server-side OpenRouter key.
        // This also covers the default chat path when the user has not selected a provider.
        const textProvider = process.env.AI_COST_MODE === "free" ? "openrouter" : provider;
        if (textProvider) {
          if (textProvider === "openrouter" && !String(providerApiKey || process.env.OPENROUTER_API_KEY || "").trim()) {
            return res.status(503).json({
              success: false,
              error: "OpenRouter is not configured. Add OPENROUTER_API_KEY to the Vercel Production environment and redeploy."
            });
          }
          if (type !== "text") {
            return res.status(400).json({
              success: false,
              error: "Connected model providers currently support text generation only."
            });
          }
          if (!providerApiKey && textProvider !== "openrouter") {
            return res.status(400).json({
              success: false,
              error: "An API key is required for the selected provider."
            });
          }
          const result = await generateWithProvider({
            provider: textProvider,
            apiKey: providerApiKey,
            model: process.env.AI_COST_MODE === "free" ? "openrouter/free" : model,
            prompt
          });
          res.set("Cache-Control", "no-store");
          return res.json({
            success: true,
            type: "text",
            content: result.content,
            provider: result.provider,
            model: result.model
          });
        }

        // =========================
        // API KEY
        // =========================

        const apiKey = process.env.OPENAI_API_KEY;

        if (!apiKey) {
          return res.status(503).json({
            success: false,
            error: "OPENAI_API_KEY is not configured on Vercel.",
          });
        }

        const client = new OpenAI({
          apiKey,
        });

        // =========================
        // TEXT
        // =========================

        if (type === "text") {
          const response = await client.responses.create({
            model: "gpt-5.6-luna",
            input: prompt,
          });

          return res.json({
            success: true,
            type: "text",
            content: response.output_text || "",
          });
        }

        return res.status(400).json({
          success: false,
          error: "This endpoint generates text only. Use /api/ai/image for images.",
        });

      } catch (error) {
        console.error(
          "[AI Workspace] Generation error:",
          error
        );

        return res.status(500).json({
          success: false,
          error: "AI generation failed",
          message: redactSecrets(error?.message || "Unknown error"),
          code: error?.code || null,
          status: error?.status || null,
        });
      }
    });

    // Images are always billed to the caller's own key, never the server's.
    router.post("/image", modelLimit, async (req, res) => {
      const { prompt, apiKey, size = "1024x1024" } = req.body || {};
      if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000) {
        return res.status(400).json({ success: false, error: "Describe the image in up to 4,000 characters." });
      }
      if (typeof apiKey !== "string" || apiKey.length < 8) {
        return res.status(400).json({ success: false, error: "An OpenAI API key is required." });
      }
      if (!["1024x1024", "1024x1536", "1536x1024"].includes(size)) {
        return res.status(400).json({ success: false, error: "Unsupported image size." });
      }
      try {
        const client = new OpenAI({ apiKey });
        // JPEG keeps the reply under Vercel's response size limit.
        const image = await client.images.generate({ model: "gpt-image-2.6-flare", prompt, size, output_format: "jpeg", output_compression: 85 });
        const data = image.data?.[0]?.b64_json;
        if (!data) throw new Error("No image was returned.");
        res.set("Cache-Control", "no-store");
        return res.json({ success: true, content: `data:image/jpeg;base64,${data}` });
      } catch (error) {
        return res.status(error.status || 500).json({ success: false, error: redactSecrets(error.message) || "Image generation failed." });
      }
    });

    return router;
  },

  async start() {
    console.log("AI Workspace module ready.");

    eventBus.emit("module:ready", {
      module: "ai",
      version: "0.4.0",
    });
  },
};
