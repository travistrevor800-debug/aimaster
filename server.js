import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import ModuleLoader from "./moduleLoader.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

app.disable("x-powered-by");

// Behind Vercel/Render the client IP arrives in X-Forwarded-For. Trusting one
// hop keeps per-IP rate limits meaningful without letting clients spoof the header.
const trustProxy = process.env.TRUST_PROXY ?? (process.env.VERCEL || process.env.RENDER ? "1" : "");
if (trustProxy !== "") app.set("trust proxy", /^\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

// Baseline browser protections for every response.
app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    // The Audio Lab records a voiceover, so the microphone is allowed for this origin only.
    "Permissions-Policy": "camera=(), microphone=(self), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' data: blob:",
      // The Video Lab and trend lookup call Google APIs straight from the browser; data: covers
      // fetch() of generated media. Nothing else may be contacted.
      "connect-src 'self' data: https://generativelanguage.googleapis.com https://www.googleapis.com",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  });
  if (process.env.NODE_ENV === "production") {
    res.set("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  }
  next();
});

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "*",
  })
);

app.use(express.json({ limit: "256kb" }));

// Frontend static assets are served before the API routes.
const publicDir = path.join(__dirname, "public");
app.use(express.static(publicDir));

// Load and mount modules before the frontend fallback route.
// This ensures valid /api/* requests reach their module routers rather
// than being swallowed by the single-page-app index.html fallback.
const loader = new ModuleLoader();
await loader.load();
await loader.startAll();
loader.mountRoutes(app);

// Health
app.get("/api/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({
    status: "ok",
    service: "BUTCHERAI Backend",
    modulesLoaded: loader.list().length,
    modules: loader.list().map((module) => module.name),
  });
});

// API information
app.get("/api", (_req, res) => {
  res.json({
    name: "BUTCHERAI Backend",
    status: "running",
    health: "/api/health",
    dashboard: "/",
  });
});

// Unknown API routes must return JSON, never the HTML app shell.
app.use("/api", (_req, res) => {
  res.status(404).json({
    success: false,
    error: "API route not found.",
  });
});

// Frontend fallback
app.get(/.*/, (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

// Central error handler: malformed JSON and oversized bodies get a clean JSON
// answer instead of an HTML stack trace.
// eslint-disable-next-line no-unused-vars
app.use((error, _req, res, _next) => {
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ success: false, error: "Request body is not valid JSON." });
  }
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ success: false, error: "Request body is too large." });
  }
  console.error("[Server] Unhandled error:", error?.message);
  return res.status(500).json({ success: false, error: "Internal server error." });
});

// Start listening when run directly (npm start / node server.js). Importing the
// app (tests, Vercel's @vercel/node runtime) never opens a port.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain && !process.env.VERCEL) {
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => {
    console.log(`BUTCHERAI listening on http://localhost:${port}`);
  });
  const shutdown = async (signal) => {
    console.log(`[Server] ${signal} received, shutting down.`);
    await loader.stopAll();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

export default app;
