import { Router } from "express";
import OpenAI from "openai";
import eventBus from "./eventBus.js";
import { providerCatalog, generateWithProvider } from "./providerAdapters.js";
import { assessTask, buildPlannerPrompt, parseTaskPlan } from "./agentEngine.js";
import { securityToolCatalog, buildSecurityReport } from "./securityWorkbench.js";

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

    router.post("/agent/plan", async (req, res) => {
      try {
        const { prompt, provider, apiKey, model } = req.body || {};
        const assessment = assessTask(prompt);
        if (!assessment.allowed) {
          return res.status(403).json({ success: false, error: assessment.reason });
        }
        if (!provider || !apiKey) {
          return res.status(400).json({ success: false, error: "Connect an AI provider before asking BUTCHERAI to plan tasks." });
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
        return res.status(error.status || 400).json({ success: false, error: error.message || "Task planning failed." });
      }
    });

    router.post("/providers/test", async (req, res) => {
      try {
        const { provider, apiKey, model } = req.body || {};
        const result = await generateWithProvider({ provider, apiKey, model, prompt: "Reply with exactly: BUTCHERAI connection successful." });
        res.set("Cache-Control", "no-store");
        return res.json({ success: true, provider: result.provider, model: result.model, message: "Connection successful." });
      } catch (error) {
        return res.status(error.status || 400).json({ success: false, error: error.message || "Connection test failed." });
      }
    });

    router.post("/generate", async (req, res) => {
      try {
        const { prompt, type = "text", provider, apiKey: providerApiKey, model } = req.body;

        // =========================
        // VALIDATION
        // =========================

        if (!prompt || typeof prompt !== "string") {
          return res.status(400).json({
            success: false,
            error: "prompt is required",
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

        if (provider) {
          if (type !== "text") {
            return res.status(400).json({
              success: false,
              error: "Custom provider connections currently support text generation only."
            });
          }
          if (!providerApiKey) {
            return res.status(400).json({
              success: false,
              error: "An API key is required for the selected provider."
            });
          }
          const result = await generateWithProvider({
            provider,
            apiKey: providerApiKey,
            model,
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

        // =========================
        // IMAGE
        // =========================

        if (type === "image") {
          const response = await client.responses.create({
            model: "gpt-5.6-luna",
            input: prompt,
            tools: [
              {
                type: "image_generation",
              },
            ],
          });

          const imageCall = response.output?.find(
            (item) => item.type === "image_generation_call"
          );

          if (!imageCall?.result) {
            return res.status(500).json({
              success: false,
              type: "image",
              error: "Image generation returned no image.",
            });
          }

          return res.json({
            success: true,
            type: "image",
            content: `data:image/png;base64,${imageCall.result}`,
          });
        }

        // =========================
        // AUDIO / TEXT TO SPEECH
        // =========================

        if (type === "audio") {
          const speech = await client.audio.speech.create({
            model: "gpt-4o-mini-tts",
            voice: "alloy",
            input: prompt,
            response_format: "mp3",
          });

          const audioBuffer = Buffer.from(
            await speech.arrayBuffer()
          );

          return res.json({
            success: true,
            type: "audio",
            content: `data:audio/mpeg;base64,${audioBuffer.toString(
              "base64"
            )}`,
          });
        }

        // =========================
        // VIDEO / SORA
        // =========================

        if (type === "video") {
          const video = await client.videos.create({
            model: "sora-2",
            prompt,
            seconds: "4",
            size: "1280x720",
          });

          return res.json({
            success: true,
            type: "video",
            status: video.status,
            videoId: video.id,
            progress: video.progress || 0,
            message:
              "Video generation started. Use the video status endpoint to check progress.",
          });
        }

      } catch (error) {
        console.error(
          "[AI Workspace] Generation error:",
          error
        );

        return res.status(500).json({
          success: false,
          error: "AI generation failed",
          message: error?.message || "Unknown error",
          code: error?.code || null,
          status: error?.status || null,
        });
      }
    });

    // =========================
    // VIDEO STATUS
    // =========================

    router.get("/video/:videoId", async (req, res) => {
      try {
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

        const video = await client.videos.retrieve(
          req.params.videoId
        );

        let content = null;

        // If completed, obtain the video content.
        if (video.status === "completed") {
          const response =
            await client.videos.downloadContent(video.id);

          const buffer = Buffer.from(
            await response.arrayBuffer()
          );

          content = `data:video/mp4;base64,${buffer.toString(
            "base64"
          )}`;
        }

        return res.json({
          success: true,
          type: "video",
          videoId: video.id,
          status: video.status,
          progress: video.progress || 0,
          content,
          error: video.error || null,
        });

      } catch (error) {
        console.error(
          "[AI Workspace] Video status error:",
          error
        );

        return res.status(500).json({
          success: false,
          error: "Failed to retrieve video status",
          message: error?.message || "Unknown error",
        });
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
