import crypto from "node:crypto";
import { neon } from "@neondatabase/serverless";

const db = () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured.");
  return neon(process.env.DATABASE_URL);
};

const sha256 = value => crypto.createHash("sha256").update(String(value)).digest("hex");
const safeName = value => typeof value === "string" && /^[A-Za-z0-9_.-]{1,100}$/.test(value) && !value.startsWith(".") && !value.endsWith(".git");
const safePath = value => {
  if (typeof value !== "string" || !value || value.length > 240 || value.startsWith("/") || value.includes("\\") || value.split("/").some(part => !part || part === "." || part === "..")) return false;
  if (/(^|\/)\.git(\/|$)/i.test(value) || /^\.github\/workflows\//i.test(value)) return false;
  return /^[A-Za-z0-9._/@+-]+$/.test(value);
};

function encryptionKey() {
  const raw = String(process.env.CONNECTOR_ENCRYPTION_KEY || "");
  if (!raw) throw new Error("CONNECTOR_ENCRYPTION_KEY is not configured.");
  const decoded = Buffer.from(raw, "base64url");
  const key = decoded.length === 32 ? decoded : Buffer.from(raw, "utf8");
  if (key.length !== 32) throw new Error("CONNECTOR_ENCRYPTION_KEY must be a 32-byte base64url value.");
  return key;
}

function encryptToken(token) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString("base64url")).join(".");
}

function decryptToken(value) {
  const parts = String(value || "").split(".");
  if (parts.length !== 3) throw new Error("Stored connector credential is invalid.");
  const [iv, tag, ciphertext] = parts.map(part => Buffer.from(part, "base64url"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

function appUrl(req) {
  const configured = String(process.env.APP_URL || "").trim().replace(/\/$/, "");
  return configured || `${req.protocol}://${req.get("host")}`;
}

function callbackUrl(req) {
  return String(process.env.GITHUB_REDIRECT_URI || `${appUrl(req)}/api/connectors/github/callback`).trim();
}

function htmlMessage(title, message, success = false) {
  const color = success ? "#3ecf8e" : "#e5484d";
  const safe = String(message).replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title} · BUTCHERAI</title><body style="margin:0;background:#0c0d10;color:#eceef2;font:16px system-ui;display:grid;min-height:100vh;place-items:center"><main style="max-width:520px;margin:24px;padding:28px;border:1px solid #2a2e37;border-radius:18px;background:#14161b"><p style="color:${color};font-weight:700">BUTCHERAI CONNECTORS</p><h1>${title}</h1><p>${safe}</p><a style="color:#ff777c" href="/">Return to BUTCHERAI</a></main></body></html>`;
}

async function getConnection(userId) {
  const rows = await db().query("SELECT provider_account_id,account_login,scopes,connected_at,updated_at,access_token_ciphertext FROM public.app_connections WHERE user_id=$1 AND provider='github' LIMIT 1", [userId]);
  return rows[0] || null;
}

async function githubApi(token, endpoint, options = {}) {
  const response = await fetch(`https://api.github.com${endpoint}`, {
    ...options,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
    cache: "no-store",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(response.status === 401 ? "GitHub authorization expired. Reconnect GitHub." : response.status === 403 ? "GitHub denied this action. Check the permissions granted to BUTCHERAI." : data.message || "GitHub request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

export function mountConnectorRoutes(app, neonSession) {
  function sameOrigin(req, res, next) {
    const origin = req.get("origin");
    const expected = `${req.protocol}://${req.get("host")}`;
    if (origin && origin !== expected) return res.status(403).json({ success: false, error: "Cross-origin connector actions are not allowed." });
    if (req.get("sec-fetch-site") === "cross-site") return res.status(403).json({ success: false, error: "Cross-origin connector actions are not allowed." });
    return next();
  }

  async function signedIn(req, res) {
    const session = await neonSession(req);
    if (!session?.user?.id) {
      res.status(401).json({ success: false, error: "Please sign in to BUTCHERAI first." });
      return null;
    }
    return session;
  }

  async function requireGitHub(req, res, session) {
    const connection = await getConnection(session.user.id);
    if (!connection) {
      res.status(409).json({ success: false, error: "Connect your GitHub account first." });
      return null;
    }
    try {
      return { connection, token: decryptToken(connection.access_token_ciphertext) };
    } catch (error) {
      console.error("[Connector credential]", error.message);
      res.status(503).json({ success: false, error: "GitHub credentials could not be unlocked. Check connector encryption configuration." });
      return null;
    }
  }

  app.get("/api/connectors", async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      const connection = await getConnection(session.user.id);
      res.set("Cache-Control", "no-store");
      res.json({
        connectors: [
          { id: "github", name: "GitHub", configured: Boolean(process.env.GITHUB_CLIENT_ID && process.env.GITHUB_CLIENT_SECRET && process.env.CONNECTOR_ENCRYPTION_KEY), status: connection ? "connected" : "not_connected", account: connection?.account_login || null, scopes: connection?.scopes || [], connectedAt: connection?.connected_at || null, capabilities: ["repositories.read", "repositories.create", "files.read", "files.write"] },
        ],
        available: ["github"],
      });
    } catch (error) {
      console.error("[Connectors]", error.message);
      res.status(503).json({ success: false, error: "Could not load connected apps." });
    }
  });

  app.get("/api/connectors/github/connect", async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      if (!process.env.GITHUB_CLIENT_ID || !process.env.GITHUB_CLIENT_SECRET) {
        return res.status(503).json({ success: false, error: "GitHub OAuth is not configured yet. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET in Vercel." });
      }
      const state = crypto.randomBytes(32).toString("base64url");
      await db().query("DELETE FROM public.connector_oauth_states WHERE expires_at < now()");
      await db().query("INSERT INTO public.connector_oauth_states (state_hash,user_id,provider,expires_at) VALUES ($1,$2,'github',now()+interval '10 minutes')", [sha256(state), session.user.id]);
      const url = new URL("https://github.com/login/oauth/authorize");
      url.searchParams.set("client_id", process.env.GITHUB_CLIENT_ID);
      url.searchParams.set("redirect_uri", callbackUrl(req));
      url.searchParams.set("scope", "repo read:user user:email");
      url.searchParams.set("state", state);
      return res.redirect(302, url.toString());
    } catch (error) {
      console.error("[GitHub connect]", error.message);
      return res.status(503).json({ success: false, error: "Could not start GitHub authorization." });
    }
  });

  app.get("/api/connectors/github/callback", async (req, res) => {
    try {
      const session = await neonSession(req);
      const code = String(req.query.code || "");
      const state = String(req.query.state || "");
      if (!session?.user?.id || !code || !state || state.length > 200) return res.status(400).send(htmlMessage("Connection not completed", "The sign-in session or GitHub authorization response is missing. Return to BUTCHERAI and try again."));
      const rows = await db().query("DELETE FROM public.connector_oauth_states WHERE state_hash=$1 AND user_id=$2 AND provider='github' AND expires_at>now() RETURNING state_hash", [sha256(state), session.user.id]);
      if (!rows.length) return res.status(400).send(htmlMessage("Authorization expired", "This GitHub connection request was expired or already used. Start the connection again."));
      const tokenResponse = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: process.env.GITHUB_CLIENT_ID, client_secret: process.env.GITHUB_CLIENT_SECRET, code, redirect_uri: callbackUrl(req) }),
        cache: "no-store",
      });
      const tokenData = await tokenResponse.json().catch(() => ({}));
      if (!tokenResponse.ok || !tokenData.access_token) return res.status(400).send(htmlMessage("GitHub connection failed", "GitHub did not issue an access token. Check the OAuth app configuration and callback URL."));
      const token = tokenData.access_token;
      const profile = await githubApi(token, "/user");
      const scopes = String(tokenData.scope || "").split(",").map(value => value.trim()).filter(Boolean);
      await db().query(
        "INSERT INTO public.app_connections (user_id,provider,provider_account_id,account_login,access_token_ciphertext,scopes,connected_at,updated_at) VALUES ($1,'github',$2,$3,$4,$5,now(),now()) ON CONFLICT (user_id,provider) DO UPDATE SET provider_account_id=EXCLUDED.provider_account_id,account_login=EXCLUDED.account_login,access_token_ciphertext=EXCLUDED.access_token_ciphertext,scopes=EXCLUDED.scopes,updated_at=now()",
        [session.user.id, String(profile.id), String(profile.login), encryptToken(token), scopes]
      );
      return res.status(200).send(htmlMessage("GitHub connected", `Your GitHub account @${profile.login} is now connected. You can close this tab and return to BUTCHERAI.`, true));
    } catch (error) {
      console.error("[GitHub callback]", error.message);
      return res.status(503).send(htmlMessage("Connection failed", "BUTCHERAI could not complete the GitHub connection. Check the OAuth settings and try again."));
    }
  });

  app.delete("/api/connectors/github", sameOrigin, async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      await db().query("DELETE FROM public.app_connections WHERE user_id=$1 AND provider='github'", [session.user.id]);
      res.json({ success: true, message: "GitHub disconnected from BUTCHERAI." });
    } catch (error) {
      console.error("[GitHub disconnect]", error.message);
      res.status(503).json({ success: false, error: "Could not disconnect GitHub." });
    }
  });

  app.get("/api/connectors/github/repos", async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      const auth = await requireGitHub(req, res, session); if (!auth) return;
      const repos = await githubApi(auth.token, "/user/repos?sort=updated&per_page=50&affiliation=owner,collaborator,organization_member");
      res.set("Cache-Control", "no-store");
      res.json({ repositories: repos.map(repo => ({ id: repo.id, name: repo.name, fullName: repo.full_name, description: repo.description, private: repo.private, defaultBranch: repo.default_branch, url: repo.html_url, updatedAt: repo.updated_at })) });
    } catch (error) {
      console.error("[GitHub repos]", error.message);
      res.status(error.status || 503).json({ success: false, error: error.message || "Could not read GitHub repositories." });
    }
  });

  app.post("/api/connectors/github/repos", sameOrigin, async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      const auth = await requireGitHub(req, res, session); if (!auth) return;
      const name = String(req.body?.name || "").trim();
      const description = String(req.body?.description || "").trim().slice(0, 350);
      if (!safeName(name)) return res.status(400).json({ success: false, error: "Use a repository name with letters, numbers, dots, underscores or hyphens." });
      const repo = await githubApi(auth.token, "/user/repos", { method: "POST", body: JSON.stringify({ name, description, private: req.body?.private !== false, auto_init: true }) });
      res.status(201).json({ success: true, repository: { fullName: repo.full_name, url: repo.html_url, private: repo.private, defaultBranch: repo.default_branch } });
    } catch (error) {
      console.error("[GitHub create repo]", error.message);
      res.status(error.status || 503).json({ success: false, error: error.message || "Could not create the GitHub repository." });
    }
  });

  app.get("/api/connectors/github/repos/:owner/:repo/contents", async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      const auth = await requireGitHub(req, res, session); if (!auth) return;
      if (!safeName(req.params.owner) || !safeName(req.params.repo)) return res.status(400).json({ success: false, error: "Invalid repository name." });
      const filePath = String(req.query.path || "");
      if (filePath && !safePath(filePath)) return res.status(400).json({ success: false, error: "Invalid file path." });
      const endpoint = `/repos/${encodeURIComponent(req.params.owner)}/${encodeURIComponent(req.params.repo)}/contents${filePath ? "/" + filePath.split("/").map(encodeURIComponent).join("/") : ""}`;
      const result = await githubApi(auth.token, endpoint + (req.query.ref ? `?ref=${encodeURIComponent(String(req.query.ref).slice(0,100))}` : ""));
      res.set("Cache-Control", "no-store");
      res.json({ content: Array.isArray(result) ? result.map(item => ({ name:item.name,path:item.path,type:item.type,size:item.size,url:item.html_url })) : { name:result.name,path:result.path,type:result.type,size:result.size,content:result.encoding === "base64" ? Buffer.from(result.content.replace(/\n/g, ""), "base64").toString("utf8") : null,sha:result.sha,url:result.html_url } });
    } catch (error) {
      console.error("[GitHub read]", error.message);
      res.status(error.status || 503).json({ success: false, error: error.message || "Could not read the GitHub file." });
    }
  });

  app.put("/api/connectors/github/repos/:owner/:repo/contents", sameOrigin, async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      const auth = await requireGitHub(req, res, session); if (!auth) return;
      if (!safeName(req.params.owner) || !safeName(req.params.repo)) return res.status(400).json({ success: false, error: "Invalid repository name." });
      const filePath = String(req.body?.path || "");
      const content = req.body?.content;
      if (!safePath(filePath) || typeof content !== "string" || Buffer.byteLength(content, "utf8") > 1_000_000) return res.status(400).json({ success: false, error: "Provide a valid file path and file content under 1 MB." });
      const message = String(req.body?.message || `BUTCHERAI: update ${filePath}`).trim().slice(0,200);
      const branch = String(req.body?.branch || "").trim();
      const endpoint = `/repos/${encodeURIComponent(req.params.owner)}/${encodeURIComponent(req.params.repo)}/contents/${filePath.split("/").map(encodeURIComponent).join("/")}`;
      let sha;
      try { const existing = await githubApi(auth.token, endpoint + (branch ? `?ref=${encodeURIComponent(branch)}` : "")); sha = existing.sha; }
      catch (error) { if (error.status !== 404) throw error; }
      const payload = { message, content: Buffer.from(content, "utf8").toString("base64"), ...(branch ? { branch } : {}), ...(sha ? { sha } : {}) };
      const result = await githubApi(auth.token, endpoint, { method: "PUT", body: JSON.stringify(payload) });
      res.status(200).json({ success: true, path: filePath, commit: result.commit?.sha || null, url: result.content?.html_url || null });
    } catch (error) {
      console.error("[GitHub write]", error.message);
      res.status(error.status || 503).json({ success: false, error: error.message || "Could not write the GitHub file." });
    }
  });

  app.post("/api/connectors/github/projects", sameOrigin, async (req, res) => {
    try {
      const session = await signedIn(req, res); if (!session) return;
      const auth = await requireGitHub(req, res, session); if (!auth) return;
      if (req.body?.confirm !== true) return res.status(400).json({ success: false, error: "Confirm repository creation before proceeding." });
      const name = String(req.body?.name || "").trim();
      const description = String(req.body?.description || "").trim().slice(0,350);
      const files = Array.isArray(req.body?.files) ? req.body.files : [];
      if (!safeName(name)) return res.status(400).json({ success: false, error: "Use a valid repository name." });
      const totalBytes = files.reduce((sum, file) => sum + (typeof file?.content === "string" ? Buffer.byteLength(file.content, "utf8") : 0), 0);
      if (files.length > 12 || totalBytes > 200_000 || files.some(file => !safePath(file?.path) || typeof file?.content !== "string" || Buffer.byteLength(file.content, "utf8") > 1_000_000)) return res.status(400).json({ success: false, error: "Project files are invalid or exceed the 12-file / 200 KB starter-project limit." });
      const repo = await githubApi(auth.token, "/user/repos", { method: "POST", body: JSON.stringify({ name, description, private: req.body?.private !== false, auto_init: true }) });
      const committed = [];
      for (const file of files) {
        const endpoint = `/repos/${encodeURIComponent(repo.owner.login)}/${encodeURIComponent(repo.name)}/contents/${file.path.split("/").map(encodeURIComponent).join("/")}`;
        const result = await githubApi(auth.token, endpoint, { method: "PUT", body: JSON.stringify({ message: `BUTCHERAI: add ${file.path}`, content: Buffer.from(file.content, "utf8").toString("base64"), branch: repo.default_branch }) });
        committed.push({ path: file.path, commit: result.commit?.sha || null });
      }
      res.status(201).json({ success: true, repository: { fullName: repo.full_name, url: repo.html_url, private: repo.private, defaultBranch: repo.default_branch }, committed });
    } catch (error) {
      console.error("[GitHub project create]", error.message);
      res.status(error.status || 503).json({ success: false, error: error.message || "Could not create the project repository." });
    }
  });
}
