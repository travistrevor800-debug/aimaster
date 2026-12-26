import crypto from "node:crypto";

/**
 * Small, dependency-free security helpers shared by the API modules.
 * Everything here is pure or self-contained so it can be unit tested
 * without starting Express.
 */

/* ---------------------------------------------------------------
   Rate limiting (fixed-window counter per key)
--------------------------------------------------------------- */

export function createRateLimiter({
  windowMs = 60_000,
  max = 60,
  keyFn = (req) => req.ip || req.socket?.remoteAddress || "unknown",
  now = () => Date.now(),
  maxKeys = 10_000,
} = {}) {
  const hits = new Map();

  function sweep(t) {
    for (const [key, entry] of hits) {
      if (entry.resetAt <= t) hits.delete(key);
    }
  }

  function check(key) {
    const t = now();
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= t) {
      if (hits.size >= maxKeys) sweep(t);
      // Still full after sweeping: fail closed for new keys.
      if (hits.size >= maxKeys) return { allowed: false, retryAfter: Math.ceil(windowMs / 1000) };
      entry = { count: 0, resetAt: t + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    return {
      allowed: entry.count <= max,
      remaining: Math.max(0, max - entry.count),
      retryAfter: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)),
    };
  }

  function middleware(req, res, next) {
    const result = check(keyFn(req));
    res.set("X-RateLimit-Limit", String(max));
    res.set("X-RateLimit-Remaining", String(result.remaining ?? 0));
    if (!result.allowed) {
      res.set("Retry-After", String(result.retryAfter));
      return res.status(429).json({ success: false, error: "Too many requests. Please slow down and retry shortly." });
    }
    return next();
  }

  middleware.check = check;
  middleware.size = () => hits.size;
  return middleware;
}

/* ---------------------------------------------------------------
   API key guard for state-changing routes
--------------------------------------------------------------- */

export function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Requires `x-api-key` (or `Authorization: Bearer ...`) to match the secret
 * in `process.env[envName]`.
 *  - secret set        -> always enforced
 *  - secret unset      -> allowed in development, refused (503) in production
 *    so a forgotten env var can never leave a publishing endpoint open.
 */
export function requireApiKey(envName, { env = process.env } = {}) {
  return function apiKeyGuard(req, res, next) {
    const secret = env[envName];
    if (!secret) {
      // Hosted platforms count as production even when NODE_ENV was never set.
      if (env.NODE_ENV === "production" || env.VERCEL || env.RENDER) {
        return res.status(503).json({ success: false, error: "This endpoint is disabled until an API key is configured on the server." });
      }
      return next();
    }
    const header = req.get?.("x-api-key") || "";
    const bearer = (req.get?.("authorization") || "").replace(/^Bearer\s+/i, "");
    const supplied = header || bearer;
    if (!supplied || !safeEqual(supplied, secret)) {
      return res.status(401).json({ success: false, error: "Missing or invalid API key." });
    }
    return next();
  };
}

/* ---------------------------------------------------------------
   OAuth state + PKCE store (single-use, expiring, size-capped)
--------------------------------------------------------------- */

const b64url = (buf) => buf.toString("base64url");

export function createPkcePair() {
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge, method: "S256" };
}

export function createOAuthStateStore({ ttlMs = 10 * 60_000, maxEntries = 1000, now = () => Date.now() } = {}) {
  const entries = new Map();

  function prune() {
    const t = now();
    for (const [key, value] of entries) {
      if (value.expiresAt <= t) entries.delete(key);
    }
  }

  return {
    /** Creates a state value bound to a platform (and optional PKCE verifier). */
    issue(platform, { pkce = false } = {}) {
      prune();
      if (entries.size >= maxEntries) {
        // Drop the oldest entry rather than growing without bound.
        entries.delete(entries.keys().next().value);
      }
      const state = b64url(crypto.randomBytes(24));
      const record = { platform, expiresAt: now() + ttlMs, verifier: null };
      let challenge = null;
      if (pkce) {
        const pair = createPkcePair();
        record.verifier = pair.verifier;
        challenge = pair.challenge;
      }
      entries.set(state, record);
      return { state, codeChallenge: challenge };
    },
    /** Validates and consumes a state. Returns { verifier } or null. */
    consume(state, platform) {
      if (typeof state !== "string" || state.length > 200) return null;
      const record = entries.get(state);
      if (!record) return null;
      entries.delete(state); // single use, even on mismatch
      if (record.expiresAt <= now() || record.platform !== platform) return null;
      return { verifier: record.verifier };
    },
    size: () => entries.size,
  };
}

/* ---------------------------------------------------------------
   Text hygiene
--------------------------------------------------------------- */

/* eslint-disable no-control-regex */
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

/** Removes control, zero-width and bidi-override characters; keeps \n and \t. */
export function cleanText(value) {
  return String(value ?? "").normalize("NFC").replace(CONTROL_CHARS, "");
}

/** Redacts anything that looks like a secret before it is logged or returned. */
export function redactSecrets(message) {
  return String(message ?? "")
    .replace(/(?:sk|pk|rk)-[A-Za-z0-9_-]{8,}/g, "[redacted-key]")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [redacted]")
    .replace(/([?&](?:access_token|client_secret|code|refresh_token|api_key)=)[^&\s]+/gi, "$1[redacted]")
    .slice(0, 500);
}
