import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import ModuleLoader from "./moduleLoader.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

app.use(
  cors({
    origin: process.env.FRONTEND_URL || "*",
  })
);

app.use(express.json());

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
app.get("*", (_req, res) => {
  res.sendFile(path.join(publicDir, "index.html"));
});

export default app;
