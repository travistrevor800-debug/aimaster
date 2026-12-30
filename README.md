# Connector Interface

Every file in this folder exports the same shape, so `social-sync/index.js`
can treat all platforms interchangeably:

```js
export function getAuthUrl() {}           // returns the OAuth URL to start the connect flow
export async function handleCallback(code) {}  // exchanges the OAuth code for tokens, stores them
export async function getTrends() {}      // returns [{ topic, platform, score, url }]
export async function post(content) {}    // publishes content, returns { success, postUrl }
```

## Platform notes (as of mid-2025 - verify current terms before building)

- **YouTube** - Data API v3. Uploads + trending video lists both supported.
  Easiest platform to get API approval for.
- **X (Twitter)** - API v2. Posting works on paid tiers. Trends endpoint
  exists but access has shifted around paid tiers - check current pricing.
- **Instagram / Facebook** - Meta Graph API. Requires a Business or Creator
  account and Meta App Review before you can post on a user's behalf.
  No public "trending topics" endpoint - you'll need a third-party trend
  source or manual curation.
- **TikTok** - Content Posting API exists but has a stricter approval
  process and posting quotas. No public trends API - same caveat as IG.

**Recommended build order:** YouTube and X first (lowest approval friction),
then Instagram/TikTok once you're ready to go through platform review.
Treat trend detection for IG/TikTok as a manual or third-party-fed input
until you have a reliable API source.

---

## Server configuration (Social Sync)

| Variable | Purpose |
| --- | --- |
| `SOCIAL_SYNC_API_KEY` | Secret required (`x-api-key` header or `Authorization: Bearer`) for `POST /post`, `DELETE /queue/:id`, `POST /process` and `DELETE /connect/:platform`. **If unset in production these routes refuse all requests.** |
| `SOCIAL_SYNC_WORKER=1` | Start the background publisher on a long-lived server. Leave unset on serverless hosts and call `POST /api/social-sync/process` from a cron job instead. |
| `TRUST_PROXY` | Number of proxy hops to trust for client IPs (defaults to `1` on Vercel/Render). Needed for correct per-IP rate limits. |
| `FRONTEND_URL` | Allowed CORS origin (defaults to `*`). |
| `<PLATFORM>_CLIENT_ID` / `_CLIENT_SECRET` / `_REDIRECT_URI` | OAuth credentials (`TIKTOK_CLIENT_KEY` for TikTok). `X` needs only `X_CLIENT_ID` and `X_REDIRECT_URI` (PKCE). |

### OAuth flow

1. `GET /api/social-sync/connect/:platform` returns `{ authUrl, state }`. Every attempt gets a random single-use `state` (10 minute expiry); X also gets a PKCE challenge.
2. The platform redirects the user to your `*_REDIRECT_URI`, which should forward `code` and `state` to `GET /api/social-sync/callback/:platform`.
3. The server validates `state`, exchanges the code and keeps the tokens in server memory. Tokens are never returned by any route.

> Token storage is in memory and publishing is still stubbed: **no post is published yet**. Persist tokens (encrypted) and the job queue in a database before enabling real publishing on a multi-instance or serverless deployment.

### Posting

`POST /api/social-sync/post` with `{ "platforms": ["x"], "content": "...", "scheduledFor": "2027-01-05T09:00:00Z" }`.
Content is cleaned of control/bidi characters and checked against per-platform length limits. Failed platforms retry with exponential backoff (3 attempts), time out after 20 s, and a platform that already succeeded is never re-posted.


## BUTCHERAI app connectors

The Connected apps workspace currently supports GitHub OAuth. A signed-in user can authorize GitHub, list accessible repositories, read repository files, create repositories, and commit files. GitHub tokens are encrypted with AES-256-GCM before being stored in Neon; OAuth state is stored in Neon and is single-use and time-limited.

Configure a GitHub OAuth App with this exact callback URL:

`https://aimaster-pink.vercel.app/api/connectors/github/callback`

Then set these Vercel environment variables for Production, Preview, and Development:

- `GITHUB_CLIENT_ID` — OAuth App client ID.
- `GITHUB_CLIENT_SECRET` — OAuth App client secret.
- `GITHUB_REDIRECT_URI` — the callback URL above.
- `CONNECTOR_ENCRYPTION_KEY` — a stable 32-byte base64url key. Do not rotate it unless all stored GitHub connections are intentionally being disconnected/re-authorized.

The GitHub OAuth flow requests `repo`, `read:user`, and `user:email` scopes. Users approve access at GitHub and can revoke it from their GitHub account settings. Repository creation and file commits require a deliberate confirmation in the project builder. The first connector is GitHub; additional providers need their own OAuth/API adapter and scoped permission review before being enabled.
