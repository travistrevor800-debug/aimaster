import express from "express";
import cors from "cors";
import path from "path";
import { fileURLToPath } from "url";
import ModuleLoader from "./moduleLoader.js";
import { neon } from "@neondatabase/serverless";
import { mountAdminRoutes } from "./adminRoutes.js";
import { mountConnectorRoutes } from "./connectors.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const app = express();

app.disable("x-powered-by");
const trustProxy = process.env.TRUST_PROXY ?? (process.env.VERCEL || process.env.RENDER ? "1" : "");
if (trustProxy !== "") app.set("trust proxy", /^\\d+$/.test(trustProxy) ? Number(trustProxy) : trustProxy);

app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(self), geolocation=(), payment=()",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' data: blob:",
      "connect-src 'self' data: https://generativelanguage.googleapis.com https://www.googleapis.com http://127.0.0.1:43177",
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  });
  if (process.env.NODE_ENV === "production") res.set("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
  next();
});

app.use(cors({ origin: process.env.FRONTEND_URL || "*" }));
app.use(express.json({ limit: "256kb" }));

const authBase = () => { const value = String(process.env.NEON_AUTH_BASE_URL || ""); return value.endsWith("/") ? value.slice(0, -1) : value; };
const database = () => neon(process.env.DATABASE_URL);
const currentOrigin = (req) => req.get("origin") || `${req.protocol}://${req.get("host")}`;

async function neonSession(req) {
  const base = authBase();
  if (!base) return null;
  const response = await fetch(`${base}/get-session`, {
    headers: { cookie: req.get("cookie") || "", origin: currentOrigin(req), accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) return null;
  const data = await response.json().catch(() => null);
  if (!data?.user || data.user.emailVerified !== true) return null;
  try { const rows = await database().query('SELECT banned FROM neon_auth."user" WHERE id = $1 LIMIT 1', [data.user.id]); if (rows[0]?.banned) return null; }
  catch (error) { console.error("[Session status]", error?.message); return null; }
  return data;
}

function isOwner(session) {
  const owner = String(process.env.AIMASTER_ADMIN_EMAIL || "").trim().toLowerCase();
  return Boolean(owner && session?.user?.email?.toLowerCase() === owner);
}

// Same-origin proxy keeps the Managed Better Auth session cookie on the app's domain.
app.all("/api/auth/*", async (req, res) => {
  const base = authBase();
  if (!base) return res.status(503).json({ message: "Authentication is not configured on the server." });
  const endpoint = req.path.startsWith("/api/auth/") ? req.path.slice(10) : "";
  if (!/^[a-zA-Z0-9/_-]{1,120}$/.test(endpoint)) return res.status(400).json({ message: "Invalid authentication route." });
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(req.method)) return res.sendStatus(405);
  try {
    const upstream = await fetch(`${base}/${endpoint}${req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""}`, {
      method: req.method,
      headers: {
        ...(req.method !== "GET" && req.method !== "HEAD" ? { "content-type": req.get("content-type") || "application/json" } : {}),
        cookie: req.get("cookie") || "",
        origin: currentOrigin(req),
        accept: req.get("accept") || "application/json",
      },
      ...(req.method !== "GET" && req.method !== "HEAD" ? { body: JSON.stringify(req.body ?? {}) } : {}),
      redirect: "manual",
      cache: "no-store",
    });
    const setCookies = upstream.headers.getSetCookie?.() || [];
    if (setCookies.length) res.setHeader("Set-Cookie", setCookies);
    for (const name of ["content-type", "cache-control", "location"]) {
      const value = upstream.headers.get(name);
      if (value) res.setHeader(name, value);
    }
    res.status(upstream.status);
    const payload = Buffer.from(await upstream.arrayBuffer());
    return res.send(payload);
  } catch (error) {
    console.error("[Auth proxy]", error?.message);
    return res.status(502).json({ message: "Authentication service could not be reached. Please retry." });
  }
});

app.get("/api/session", async (req, res) => {
  try {
    const session = await neonSession(req);
    res.set("Cache-Control", "no-store");
    return res.json({ authenticated: Boolean(session), user: session?.user ? { id: session.user.id, name: session.user.name, email: session.user.email, emailVerified: session.user.emailVerified } : null, isAdmin: isOwner(session) });
  } catch {
    return res.status(503).json({ authenticated: false, message: "Could not check your session." });
  }
});

app.get("/api/admin/overview", async (req, res) => {
  try {
    const session = await neonSession(req);
    if (!session) return res.status(401).json({ message: "Please sign in first." });
    if (!isOwner(session)) return res.status(403).json({ message: "Administrator access required." });
    res.set("Cache-Control", "no-store");
    return res.json({
      admin: { name: session.user.name, email: session.user.email },
      websiteAccountMode: true,
      paidGenerationEnabled: false,
      providers: [
        { name: "Replicate", status: process.env.REPLICATE_API_TOKEN ? "API key configured" : "Not connected", website: "https://replicate.com/" },
        { name: "Magic Hour", status: process.env.MAGIC_HOUR_API_KEY ? "API key configured" : "Not connected", website: "https://magichour.ai/" },
        { name: "MiniMax", status: process.env.MINIMAX_API_KEY ? "API key configured" : "Not connected", website: "https://www.minimaxi.com/" },
        { name: "Luma", status: process.env.LUMA_API_KEY ? "API key configured" : "Not connected", website: "https://lumalabs.ai/" },
        { name: "Topaz", status: "Website account mode", website: "https://www.topazlabs.com/" },
        { name: "RunPod", status: "Paused by admin", website: "https://www.runpod.io/" },
      ],
    });
  } catch {
    return res.status(503).json({ message: "Could not load the admin dashboard." });
  }
});

// The admin document is served only after a server-side session and owner-email check.
app.get("/admin", async (req, res) => {
  try {
    const session = await neonSession(req);
    if (!session) return res.redirect("/login");
    if (!isOwner(session)) return res.status(403).send("Administrator access required.");
    return res.sendFile(path.join(__dirname, "public", "admin.html"));
  } catch {
    return res.status(503).send("Could not verify your administrator session. Please retry.");
  }
});

mountAdminRoutes(app, neonSession, isOwner);
mountConnectorRoutes(app, neonSession);

const publicDir = path.join(__dirname, "public");

// Public authentication entry point.
app.get("/login", (_req, res) => res.sendFile(path.join(publicDir, "login.html")));

// Protect the main workspace before static middleware can serve index.html.
app.use(async (req, res, next) => {
  if (req.path !== "/" && req.path !== "/index.html") return next();
  try {
    const session = await neonSession(req);
    if (!session) return res.redirect("/login");
    return next();
  } catch {
    return res.redirect("/login");
  }
});

app.use(express.static(publicDir));

const loader = new ModuleLoader();
try {
  await loader.load();
  await loader.startAll();
  loader.mountRoutes(app);
} catch (error) {
  // Keep the web app and authentication routes available if an optional module fails.
  console.error("[Module startup] Optional module initialization failed:", error?.message);
}

app.get("/api/health", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ status: "ok", service: "BUTCHERAI Backend", modulesLoaded: loader.list().length, modules: loader.list().map((module) => module.name) });
});
app.get("/api", (_req, res) => res.json({ name: "BUTCHERAI Backend", status: "running", health: "/api/health", dashboard: "/" }));
app.use("/api", (_req, res) => res.status(404).json({ success: false, error: "API route not found." }));
app.get(/.*/, (_req, res) => res.sendFile(path.join(publicDir, "index.html")));
app.use((error, _req, res, _next) => {
  if (error?.type === "entity.parse.failed") return res.status(400).json({ success: false, error: "Request body is not valid JSON." });
  if (error?.type === "entity.too.large") return res.status(413).json({ success: false, error: "Request body is too large." });
  console.error("[Server] Unhandled error:", error?.message);
  return res.status(500).json({ success: false, error: "Internal server error." });
});

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain && !process.env.VERCEL) {
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => console.log(`BUTCHERAI listening on http://localhost:${port}`));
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
