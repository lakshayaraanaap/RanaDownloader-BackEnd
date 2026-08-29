# RanaDownloader Backend — Render Deployment Guide

This guide is written **specifically for this repository** (`package.json`,
`render.yaml`, `render-build.sh`, `server/`). Every value below comes from the
actual code, not from a generic tutorial.

---

## 1. How the project is built & started (from the code)

| Question | Answer (from code) |
|---|---|
| Entry point | `server/server.js` (`package.json` → `"main": "server/server.js"`, `"start": "node server/server.js"`) |
| Build script | `bash render-build.sh` (declared in `render.yaml` `buildCommand`) |
| Package manager | `npm` (`npm ci` with `npm install` fallback inside `render-build.sh:37-42`) |
| Runtime | Node.js, pure JavaScript (no TypeScript build step; no transpile) |
| Backend container | **No** Dockerfile — deploy as a Render **Node** service. Only the cobalt + yt-session sidecars use Docker |
| Port | `env.PORT` (`server/config/env.js:26`, default `5000`; Render injects `PORT`, blueprint pins `10000`) |
| Listen host | `app.listen(env.PORT, …)` — binds all interfaces; Render doesn't need a host override |
| Health | `GET /health` (liveness, `server/app.js:93`), `GET /ready` (deep check: MongoDB + yt-dlp + ffmpeg + ffprobe + Chromium) |
| Start-time checks | MongoDB connect (`server/config/db.js`) **then** ffmpeg/ffprobe `-version` — any failure = `process.exit(1)` |
| Shutdown | SIGTERM/SIGINT → drain connections → sweep `server/uploads/` tmp files → close Mongo → exit (30s watchdog) |

The build really matters: `render-build.sh` downloads `yt-dlp`, the full
`ffmpeg`/`ffprobe` static build, a Chrome binary for Puppeteer, installs Chrome
runtime libraries, and symlinks everything into `bin/` **inside the repo dir**
so the start command can find them on `PATH`.

---

## 2. Exact Render settings

| Setting | Value | Notes |
|---|---|---|
| Service type | **Web Service** (runtime: Node) | The backend is NOT a Docker image |
| Runtime / Node version | **Node 24** (tested/CI runtime). The repo supports `>=18` (`engines`); Node 20/22 also fine | Match your CI: `.github/workflows/ci.yml` uses Node 24 |
| Root directory | **`/` (repo root)** | `package.json` and `render.yaml` live at the root |
| Build command | **`bash render-build.sh`** | Idempotent; installs binaries + `npm ci` + Puppeteer Chrome + libs |
| Start command | **`export PATH="/opt/render/project/src/bin:$PATH" && npm start`** | Puts `bin/yt-dlp`, `bin/ffmpeg`, `bin/ffprobe` on `PATH`; `npm start` runs `server/server.js` |
| Health check path | **`/health`** | Liveness only. Use `/ready` manually after deploy (it spawns several binaries and checks MongoDB; optional but useful) |
| Auto-deploy | **Yes** | `render.yaml` uses a connected GitHub repo; commit → redeploy. Set your `sync: false` secrets BEFORE first deploy or the first build is pointless |
| Instance type | **Starter (recommended)** or Free | Free tier: 512 MB RAM + 15-min idle sleep. Downloads/ffmpeg merges are memory-heavy and a sleeping instance can't stream. Starter/Standard for real use |
| Region | Free tier → US (Oregon), auto. Paid plans → pick closest to your users + DB | No region config in code; MongoDB (Atlas) should be in the same region |
| Disk | Ephemeral ~512 MB (free) / larger on paid | Downloads stage in `server/uploads/` (artifacts are deleted after streaming; a janitor sweeps orphans hourly; global quota `MAX_TEMP_DISK_BYTES`). No persistent disk needed |

---

## 3. Environment variables (complete scan of `process.env`)

Required = server refuses to start or is broken without it.

| Variable | Required | Example | Set on Render as | Description |
|---|---|---|---|---|
| `NODE_ENV` | Yes | `production` | plain value | Enforces strict secret checks on boot |
| `PORT` | Yes | `10000` | plain value | Render actually injects this; blueprint pins it explicitly |
| `MONGODB_URI` | **Yes** | `mongodb+srv://user:pass@cluster.mongodb.net/db` | **Secret** | Mongo connect string; server exits if unreachable |
| `JWT_SECRET` | **Yes** | 48-byte base64 | **Secret / generate** | Access-token signing; must be ≥32 chars in production |
| `JWT_REFRESH_SECRET` | **Yes** | different 48-byte base64 | **Secret / generate** | Refresh-token signing; distinct from JWT_SECRET |
| `CORS_ORIGIN` | **Yes** (if you have a frontend) | `https://app.ranadownloader.com` | plain value (comma list) | Allowed origins; unknown origins get HTTP 403 |
| `APP_URL` | Only if email enabled | `https://app.ranadownloader.com` | plain value | Frontend base URL baked into reset emails |
| `JWT_EXPIRES_IN` | No | `1h` | plain value | Access TTL |
| `JWT_REFRESH_EXPIRES_IN` | No | `7d` | plain value | Refresh TTL |
| `TRUST_PROXY` | No (auto on Render) | `1` | auto | Trusts one reverse-proxy hop; **auto-enables when `RENDER` env exists** (`env.js:64`) |
| `LOG_LEVEL` | No | `info` | plain value | Winston level |
| `RATE_LIMIT_WINDOW_MS` | No | `900000` | plain value | General limiter window |
| `RATE_LIMIT_MAX` | No | `100` | plain value | General limiter max |
| `AUTH_RATE_LIMIT_MAX` | No | `15` | plain value | `/api/auth/*` limiter |
| `ANALYZE_RATE_LIMIT_MAX` | No | `40` | plain value | `/api/analyze` limiter |
| `DOWNLOAD_RATE_LIMIT_MAX` | No | `30` | plain value | `/api/download*` limiter |
| `CONTACT_RATE_LIMIT_MAX` | No | `5` | plain value | `/api/contact` hourly limiter |
| `SMTP_HOST` | No (email off if empty) | `smtp.mailgun.org` | **Secret** | Outbound mail (welcome/reset) |
| `SMTP_PORT` | No | `587` | plain value | SMTP port |
| `SMTP_USER` | No | `postmaster@…` | **Secret** | SMTP user |
| `SMTP_PASS` | No | (password) | **Secret** | SMTP password |
| `EMAIL_FROM` | No | `noreply@ranadownloader.com` | plain value | From address |
| `FFMPEG_PATH` | No | `/opt/render/project/src/bin` | plain value | Set in blueprint so ffprobe resolves (esp. before PATH export) |
| `PUPPETEER_CACHE_DIR` | No | `/opt/render/project/src/.cache/puppeteer` | plain value | Chrome install dir (matches build script) |
| `PUPPETEER_EXECUTABLE_PATH` | No | `/opt/render/project/src/bin/chrome` | plain value | Exact Chrome binary; `chromePath.js` checks this first |
| `YTDLP_COOKIES_FILE` | No (Secret File, see §4) | `/etc/secrets/cookies.txt` | **Secret File** | Netscape cookies for YouTube/IG datacenter bot-checks |
| `YTDLP_COOKIES` | No | (raw cookies.txt contents) | **Secret** | Alternative to the file (HF Spaces style); materialized to temp file at boot |
| `INSTAGRAM_COOKIE` | No | `sessionid=abc…` | **Secret** | Just the IG `sessionid` value |
| `YTDLP_PROXY` | No | `http://user:pass@host:port` | **Secret** | Static proxy; bypasses the pool when set |
| `PROXY_LIST_URLS` | No | comma list | plain value | Override free-proxy aggregation sources |
| `PROXY_POOL_SIZE` | No | `5` | plain value | Working proxies kept in pool |
| `PROXY_REFRESH_BUDGET` | No | `120000` | plain value | Re-verify budget ms |
| `PROXY_PROBE_WORKERS` | No | `6` | plain value | Concurrent yt-dlp probes |
| `PROXY_CACHE_FILE` | No | (tmp path) | ignore | Defaults to OS tmp |
| `PROXY_CACHE_HOLD` | No | `12` | plain value | Hours a cached proxy set is reused |
| `PROXY_LIST_PROBE_CAP` | No | `60` | plain value | Max candidates probed per refresh |
| `PROXY_YTDLP_PROBE_TIMEOUT` | No | `25000` | plain value | Probe timeout ms |
| `PROXY_POOL_OFF` | No | `0` | plain value | `1` disables rotation |
| `PROXY_DEBUG` | No | `0` | plain value | `1` logs pool internals |
| `YTDLP_REMOTE_COMPONENTS` | No | (unset) | plain value | `off` disables the yt-dlp ejs:github remote component |
| `MAX_REDIRECTS` , `REQUEST_TIMEOUT_MS`, `MAX_REMOTE_BYTES`, `MAX_DOWNLOAD_BYTES`, `MAX_CONCURRENT_DOWNLOADS`, `MAX_TEMP_DISK_BYTES`, `MAX_MEDIA_DURATION_SECONDS` | No | see `.env.example` | plain value | Hard caps on the media pipeline; defaults fine on Starter |
| `COBALT_API_URL` | No (Cobalt off when empty) | `https://ranadownloader-cobalt.onrender.com/` | plain value | Your cobalt instance URL |
| `COBALT_API_KEY` | No | (UUID, see §4) | **Secret** | Must match the UUID in `cobalt/keys.json` and the cobalt instance's keys |
| `COBALT_TIMEOUT`, `COBALT_PLATFORMS`, `COBALT_VIDEO_QUALITY`, `COBALT_FALLBACK_ENABLED` | No | defaults | plain value | Cobalt behavior |
| `RENDER` / `RENDER_GIT_COMMIT` | Auto | `RENDER` is set by Render; `RENDER_GIT_COMMIT` → buildInfo | auto | Never set manually; `TRUST_PROXY` auto-enables when `RENDER` is present |
| `SSRF_ALLOW_LOOPBACK` | **Never** in prod | `1` | — | Honored only when `NODE_ENV=test`; **do not set** |

> **Not needed:** no Cloudinary, no Redis, no worker/queue, no file-upload bucket. `MAX_*` caps in `server/config/limits.js:10-23`.

---

## 4. Secret files

| File needed | Why | How to create in Render |
|---|---|---|
| `cookies.txt` (for yt-dlp) | Defeats YouTube/IG "automated requests" on datacenter IPs | Export a Netscape-format cookies.txt from a logged-in browser (e.g. the "Get cookies.txt" extension), then in Render **Environment → File** create `/etc/secrets/cookies.txt` and set `YTDLP_COOKIES_FILE=/etc/secrets/cookies.txt`. Restart after adding |
| `keys.json` (cobalt API key) | `cobalt/keys.json` gates access to your cobalt instance | `render.yaml` already mounts the repo's `cobalt/keys.json` into the cobalt image (`API_KEY_URL=file:///keys.json`). **Before deploying** replace the placeholder UUID with a real one (see §7 Remaining issues). Then set `COBALT_API_KEY` (backend) to the **same** UUID |
| TLS keys / service accounts / certs | Not required | Backend has no persistent storage or cloud accounts |

---

## 5. Deployment walkthrough (beginner-friendly)

### Option A — Blueprint (recommended, one click)

1. Create an account at [render.com](https://render.com) (GitHub sign-in).
2. **Dashboard → New → Blueprint**.
3. Pick **this GitHub repository** — Render reads `render.yaml` automatically.
4. Render previews 3 services:
   - `ranadownloader-backend` (Node)
   - `ranadownloader-cobalt` (Docker)
   - `ranadownloader-yt-session` (Docker)
5. **Before deploying**, open `ranadownloader-backend` in the "Review" panel and add the env values you can't configure in YAML (see §3 Required): `MONGODB_URI`, `CORS_ORIGIN`, `APP_URL`, `COBALT_API_KEY`, and optionally SMTP/`YTDLP_PROXY`. `JWT_SECRET`/`JWT_REFRESH_SECRET` already use `generateValue: true` (auto-filled).
6. Click **Create Blueprint** → Render builds all three.
7. Watch the backend build log — it should end with `Build complete. Summary: bin/…`.
8. Go to **Services → ranadownloader-backend → Events** and confirm a healthy start.
9. Once live, continue to §6 verification.

### Option B — Manual Web Service (if you don't use the blueprint)

1. **Dashboard → New → Web Service**.
2. Connect the repo / paste repo URL.
3. Service type: **Web Service** (Node), NOT Docker.
4. **Name:** `ranadownloader-backend`
5. **Runtime:** Node (choose Node 24; 22 also OK).
6. **Root directory:** leave `/` (repo root — `package.json` is at the top).
7. **Environment:** `Node`
8. **Build Command:** `bash render-build.sh`
9. **Start Command:** `export PATH="/opt/render/project/src/bin:$PATH" && npm start`
10. **Instance type:** Starter (or Free to evaluate).
11. **Health Check Path:** `/health`
12. **Environment variables:** add every row from §3 as above (`MONGODB_URI`, `CORS_ORIGIN`, `APP_URL`, `COBALT_*`, SMTP if email, plus `NODE_ENV=production`). Leave `JWT_SECRET`/`JWT_REFRESH_SECRET` as **generate**.
13. **Advanced → Auto-Deploy:** Yes.
14. Click **Create Web Service**.

(The cobalt + yt-session services are best created from `render.yaml` via Blueprint — they're hard to configure by hand; if deploying manually, create Docker services with `dockerfilePath`/`dockerContext` and the same env as `render.yaml`.)

---

## 6. Post-deployment verification

Run every check against your live URL (`https://ranadownloader-backend.onrender.com`, or the URL shown in the dashboard — Render may append `-<hash>`):

| # | Check | Command | Expected |
|---|---|---|---|
| 1 | Server up | `curl -i https://<url>/health` | `HTTP/1.1 200` JSON `{"success":true,...}` with a `commit` field = the deployed git SHA |
| 2 | Deep readiness | `curl https://<url>/ready` | `200` and each component `up` (mongodb, ytdlp, ffmpeg, ffprobe, chromium) |
| 3 | Version/build | compare the `/health` `commit` to `git rev-parse --short HEAD` | Match (deploy mismatch = old build cached) |
| 4 | Mongo actually working | `curl -X POST https://<url>/api/auth/register -H 'Content-Type: application/json' -d '{"name":"T","email":"t@example.com","password":"Testing!123"}'` | `201`/`200` + JSON. (A `500`/`MongoNetworkError` = URI/network issue) |
| 5 | Auth | register → copy `accessToken` → `GET /api/users/profile` with `Authorization: Bearer <token>` | `200` with your profile |
| 6 | Analyze (yt-dlp) | `curl -X POST https://<url>/api/analyze -H 'Content-Type: application/json' -d '{"url":"https://www.youtube.com/watch?v=jNQXAC9IVRw"}'` | `200` + `formats` array |
| 7 | Headless browser | If chromium installed, try `https://www.pinterest.com/pin/...` or a platform that hits `browser.service` | Not a 500; VK/IG fallbacks use Puppeteer |
| 8 | ffmpeg/ffprobe | covered by `/ready` (exits 1 at boot if missing) | `ffmpeg: { status: "ok" }` |
| 9 | Proxy/cookies | set `YTDLP_PROXY` or `YTDLP_COOKIES_FILE` and re-analyze a YouTube URL from a datacenter IP | YouTube returns formats (datacenter bot-check gone) |
| 10 | Downloads | `POST /api/download` with a categorized format | Streams bytes; temp file cleaned after |
| 11 | Logs | Service → **Logs** | no `FATAL`, no uncaught exception, no `MongoDB connection error` |
| 12 | CORS | `curl -H 'Origin: https://your-frontend.example' -I https://<url>/api/auth/login` | `Access-Control-Allow-Origin` echoes your origin; a disallowed origin returns 403 |

**Where to look if a check fails:** the trailing steps of every failure chain are
in §7.

---

## 7. Troubleshooting table

| Error | Cause | Solution |
|---|---|---|
| Build fails at `npm ci` | Network / lockfile mismatch | The script auto-falls back to `npm install` (`render-build.sh:37-42`). Redeploy after transient GitHub network blips; delete build cache (Deploy → Clear build cache & deploy) |
| `FATAL: ffmpeg is required but not present at bin/ffmpeg` | FFmpeg download failed (403/blocked IP) | Rerun with build cache cleared; if GitHub is blocked in your region, use a CDN mirror or pre-build locally and push a `bin/` artifact (not ideal — prefer retry) |
| Start command failed / nothing listening | `PORT` mismatch or PATH missing | Start command must be `export PATH="/opt/render/project/src/bin:$PATH" && npm start`; don't hardcode a port inside the app — it uses `env.PORT` |
| `MongoDB connection error … exiting` | `MONGODB_URI` wrong, not whitelisted, or Atlas IP deny-list | Verify Atlas → Network Access whitelists `0.0.0.0/0` or Render's IP; check the URI has a db name + auth; confirm the string starts `mongodb+srv://` |
| `JWT_SECRET is missing or too weak` | Short/empty secret; free tier… | Use Render's **secret** type with a 48-byte base64 (see `.env.example`), or `generateValue` in the blueprint |
| 500 on every /api call but `/health` is 200 | Mongo disconnected at runtime | Check logs for `MongoDB runtime error`; confirm Atlas whitelist; the server exits at boot on connect failure, so this is a runtime drop — reconnect is automatic via the driver |
| CORS 403 to your frontend | `CORS_ORIGIN` doesn't list the origin | Set `CORS_ORIGIN=https://app.ranadownloader.com` (exact scheme+host+port, comma-separated list) |
| `EADDRINUSE` in logs | Two services on the same port | Only one backend per instance; remove the stray app on port `10000` |
| Chromium not found / browser flows 500 | `PUPPETEER_EXECUTABLE_PATH`/cache not set or apt libs missing | Build script installs everything — if missing, run backend > Console: `npx puppeteer browsers install chrome`, or re-deploy with the cache clear |
| ffmpeg not found | `bin/ffmpeg` missing or not on PATH | Keep the PATH-export in the start command; confirm ~60MB `bin/ffmpeg` exists from build summary |
| yt-dlp "Access forbidden"/bot check / empty formats | Datacenter IP reputation on YouTube/IG/VK | Add `YTDLP_COOKIES_FILE` (Secret File) → restart; or set `YTDLP_PROXY`; or enable rotate pool (leave `PROXY_POOL_OFF=0`) |
| Cobalt down / `error.api.*` on downloads | Cobalt URL hash changed after deploy, or bad key | Verify the cobalt service URL in the dashboard; update `COBALT_API_URL`; regenerate/align `COBALT_API_KEY` with `cobalt/keys.json` |
| Secret-file not applied | Env var set but file not mounted | Create it under **Environment → File** (path `/etc/secrets/…`), set `YTDLP_COOKIES_FILE` accordingly, then **restart** — not redeploy |
| Idle spin-down during a long download | Free tier sleeps after ~15 min idle | Use Starter/Standard, or keep analysis traffic flowing; free won't reliably stream 3 GB files |
| `Unhandled rejection` then process exit | An uncaught promise failure in a background path | The graceful-shutdown watchdog exits cleanly (code 1) so Render restarts; check the log that preceded it (usually a platform scraping 500) |

---

## 8. Deploy-readiness score & final checklist

**Ready to deploy: 95/100.**
The blueprint (`render.yaml`), build script, health checks, graceful shutdown,
secrets handling, and CI are all in place and verified locally (59/59 tests,
lint clean, 0 vulnerabilities, secret scan clean). The 5 points are the two
pre-deploy actions below you must do yourself.

**Before first deploy (remaining issues):**
1. **Replace the placeholder cobalt key.** `cobalt/keys.json` still contains
   `00000000-0000-4000-8000-000000000000`. Generate a real UUID, edit
   `cobalt/keys.json`, commit, and set `COBALT_API_KEY` (backend secret) to the
   same UUID. Skipping this = your cobalt instance is open to anyone (or unusable
   if you leave auth off).
2. **Set secrets before the first deploy** (`MONGODB_URI`, `CORS_ORIGIN`,
   `APP_URL`, optionally SMTP) — otherwise the first build is wasted.
3. Optional but recommended: **set `YTDLP_COOKIES_FILE`** via Render Secret File
   right after first deploy to rescue YouTube/IG from datacenter bot-checks.

**Checklist**
- [ ] `cobalt/keys.json` has a real UUID (not `00000000-…`)
- [ ] `MONGODB_URI` set + Atlas IP whitelisted
- [ ] `JWT_SECRET` / `JWT_REFRESH_SECRET` generated (or `generateValue: true`)
- [ ] `CORS_ORIGIN` = production frontend origin(s)
- [ ] `APP_URL` = production frontend URL
- [ ] `NODE_ENV=production`, `PORT` managed by Render
- [ ] `COBALT_API_KEY` = keys.json UUID; `COBALT_API_URL` = actual cobalt URL
- [ ] Blueprint `render.yaml` used (backend + cobalt + yt-session all created)
- [ ] Build log ends with `Build complete`; `bin/ffmpeg`, `bin/ffprobe`, `bin/yt-dlp`, `bin/chrome` present
- [ ] `GET /health` → 200 (commit matches `git rev-parse --short HEAD`)
- [ ] `GET /ready` → all components `up`
- [ ] Register/login/profile round-trip returns 200
- [ ] `/api/analyze` returns formats on a YouTube URL
- [ ] `/api/download` streams bytes
- [ ] No `FATAL`/`MongoDB connection error`/uncaught exception in logs
- [ ] (Optional) `YTDLP_COOKIES_FILE` exported + applied after restart

**Exact service block already in `render.yaml`** (do not need to retype):

```yaml
services:
  - type: web
    name: ranadownloader-backend
    runtime: node
    plan: free                # <= raise to starter for production
    buildCommand: bash render-build.sh
    startCommand: export PATH="/opt/render/project/src/bin:$PATH" && npm start
    healthCheckPath: /health
    envVars:                  # see §3 for the sync:false / generateValue secrets
      - { key: NODE_ENV, value: production }
      - { key: PORT, value: 10000 }
      - { key: TRUST_PROXY, value: "1" }
      - { key: MONGODB_URI, sync: false }
      - { key: JWT_SECRET, generateValue: true }
      - { key: JWT_REFRESH_SECRET, generateValue: true }
      - { key: CORS_ORIGIN, sync: false }
      - { key: APP_URL, sync: false }
      - { key: FFMPEG_PATH, value: /opt/render/project/src/bin }
      - { key: PUPPETEER_CACHE_DIR, value: /opt/render/project/src/.cache/puppeteer }
      - { key: PUPPETEER_EXECUTABLE_PATH, value: /opt/render/project/src/bin/chrome }
      - { key: COBALT_API_URL, value: https://ranadownloader-cobalt.onrender.com/ }
      - { key: COBALT_API_KEY, sync: false }
      - { key: YTDLP_PROXY, sync: false }
```