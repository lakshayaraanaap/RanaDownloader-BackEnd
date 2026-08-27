# RanaDownloader Backend

Scalable backend API for RanaDownloader built with Node.js, Express.js, MongoDB, and JWT authentication.

## Tech Stack

- **Runtime:** Node.js (>=18)
- **Framework:** Express.js
- **Database:** MongoDB with Mongoose ODM
- **Authentication:** JWT (access + refresh tokens, token-versioned revocation)
- **Password Hashing:** bcrypt
- **Validation:** AJV
- **Security:** Helmet, CORS, Rate Limiting, SSRF-guarded outbound HTTP
- **Media Pipeline:** yt-dlp, ffmpeg/ffprobe, Puppeteer (headless Chromium)
- **Logging:** Winston + Morgan (sensitive values redacted)
- **Compression:** compression

## Project Structure

```
server/
  config/           # Environment config, DB connection, constants, limits
  controllers/      # Request handlers
  routes/           # API route definitions
  models/           # Mongoose schemas
  middleware/       # Auth, validation, error handling, rate limiting, logging
  services/         # Business logic + per-platform media extractors
  utils/            # safeHttp (SSRF client), JWT, redaction, concurrency, tempDisk...
  validators/       # AJV validation schemas
  tests/            # node:test unit + integration suites
  logs/             # Application logs
  uploads/          # Transient download staging (auto-swept)
  app.js            # Express app setup
  server.js         # Server entry point
```

## Prerequisites

- Node.js >= 18
- MongoDB (local or Atlas)
- [yt-dlp](https://github.com/yt-dlp/yt-dlp) on PATH
- [ffmpeg](https://ffmpeg.org) + ffprobe on PATH (or set `FFMPEG_PATH`)

## Installation

```bash
cd Backend
npm install
```

## Configuration

```bash
cp .env.example .env
```

Edit `.env` with your values:

| Variable | Description | Default |
|---|---|---|
| `PORT` | Server port | `5000` |
| `MONGODB_URI` | MongoDB connection string | `mongodb://localhost:27017/ranadownloader` |
| `JWT_SECRET` | Access token secret | (must set) |
| `JWT_REFRESH_SECRET` | Refresh token secret | (must set) |
| `JWT_EXPIRES_IN` | Access token TTL | `1h` |
| `JWT_REFRESH_EXPIRES_IN` | Refresh token TTL | `7d` |
| `CORS_ORIGIN` | Comma-separated allowed origins | `http://localhost:3000` |
| `RATE_LIMIT_WINDOW_MS` | General rate limit window (ms) | `900000` |
| `RATE_LIMIT_MAX` | Max general requests per window | `100` |
| `AUTH_RATE_LIMIT_MAX` | Auth attempts per 15 min / IP | `15` |
| `CONTACT_RATE_LIMIT_MAX` | Contact messages per hour / IP | `5` |
| `MAX_REDIRECTS` | Outbound redirect hops (0–10) | `5` |
| `REQUEST_TIMEOUT_MS` | Outbound request timeout | `30000` |
| `MAX_REMOTE_BYTES` | Cap for in-memory remote responses | `536870912` (512 MB) |
| `MAX_DOWNLOAD_BYTES` | Per-file download cap | `3221225472` (3 GB) |
| `MAX_CONCURRENT_DOWNLOADS` | Parallel server-side downloads | `3` |
| `MAX_TEMP_DISK_BYTES` | Temp-disk quota across all downloads | `8589934592` (8 GB) |
| `MAX_MEDIA_DURATION_SECONDS` | Reject media longer than this | `21600` (6 h) |
| `FFMPEG_PATH` | Directory holding ffmpeg/ffprobe binaries | (PATH) |
| `YTDLP_COOKIES_FILE` | Netscape cookies.txt from a logged-in browser (best fix for YouTube bot-checks) | (none) |
| `YTDLP_PROXY` | Static proxy `http://user:pass@host:port`; when set, rotation is bypassed | (none) |
| `PROXY_LIST_URLS` | Comma-separated free-proxy list URLs to aggregate | 9 quality-ordered sources |
| `PROXY_POOL_SIZE` | Working proxies kept in the rotating pool | `5` |
| `PROXY_REFRESH_BUDGET` | ms budget for one pool re-verify | `120000` |
| `PROXY_PROBE_WORKERS` | Concurrent yt-dlp smoke tests during a refresh | `6` |
| `PROXY_POOL_TTL` | ms after which the pool is re-probed | `600000` |
| `PROXY_POOL_OFF` | `1` disables proxy rotation (always go direct) | `0` |

## Running

```bash
# Development (with auto-reload)
npm run dev

# Production
npm start

# Tests (uses NODE_ENV=test; integration suite needs a reachable MONGODB_URI)
npm test
```

## API Endpoints

### Auth

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/register` | No | Register a new user |
| POST | `/api/auth/login` | No | Login |
| POST | `/api/auth/logout` | Yes | Logout (clears refresh token) |
| POST | `/api/auth/logout-all` | Yes | Revoke every issued session |
| POST | `/api/auth/refresh` | No | Rotate refresh token / mint access token |
| POST | `/api/auth/forgot-password` | No | Request password reset |
| POST | `/api/auth/reset-password` | No | Reset password with token (revokes sessions) |

### User

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/users/profile` | Yes | Get current user profile |
| PUT | `/api/users/profile` | Yes | Update profile (validated: name/email/avatar) |
| DELETE | `/api/users/profile` | Yes | Delete account (cascade-deletes history) |
| PUT | `/api/users/change-password` | Yes | Change password (revokes other sessions) |

### Media

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/analyze` | Optional | Analyze a media URL (safe metadata only) |

### Download

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/download` | No | Server-side download then stream (`url`, optional `cookies`) |
| GET | `/api/download/direct` | No | Instant pipe of a CDN URL (`url` or `mediaUrl`; no cookies) |

### History

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/api/history` | Yes | Get download history (paginated) |
| DELETE | `/api/history/:id` | Yes | Delete history entry (owner only) |

### Contact

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| POST | `/api/contact` | No | Send a contact message (rate limited + cooldown) |

### Health

| Method | Endpoint | Auth | Description |
|---|---|---|---|
| GET | `/health` | No | Liveness probe |
| GET | `/ready` | No | Readiness probe (MongoDB, yt-dlp, ffmpeg, Chromium) |

## Supported Platforms

YouTube, Vimeo, Instagram, TikTok, Twitter/X, Facebook, Reddit, Pinterest,
LinkedIn, Snapchat, Rumble, Threads, Bluesky, ShareChat

> **Note:** The media analysis endpoint provides safe metadata only (title, thumbnail, platform detection). It does not bypass platform restrictions or download copyrighted content.

## Security Features

- Helmet security headers; CORS allowlist (403 for unknown origins)
- Tiered rate limiting (general, auth, analyze, download, contact)
- JWT access/refresh rotation — refresh tokens are single-use, hashed at rest,
  and carry a `ver` claim tied to the account's `tokenVersion`
- Session revocation: password change/reset and logout-all invalidate every
  previously issued token instantly
- SSRF guard: every user-supplied URL is DNS-resolved and checked against
  private/loopback/link-local ranges, re-validating each redirect hop; HLS
  playlists are validated segment-by-segment before any processing
- Byte/time caps on all outbound fetches; per-file size cap, global download
  concurrency semaphore, and a temp-disk quota on the media pipeline
- Input validation with strict AJV schemas (no unknown fields, cookies never
  accepted via query string)
- Log redaction of signed query params, cookies, and bearer/JWT strings
- Cascade deletion of personal data on account deletion

## Free-Proxy Rotation

When deployed on datacenter IPs (Render/Railway/HF Spaces), YouTube, Instagram
and VK answer yt-dlp with bot-checks or empty format lists. Beyond
`YTDLP_COOKIES_FILE`, the backend maintains a **self-verifying, rotating proxy
pool** (`server/utils/proxyPool.js`):

1. **Aggregate** — merges 9 maintained free-HTTP lists (Vann-Dev site-tested
   for YouTube/TikTok/Instagram, ClearProxy checked, proxifly, monosans,
   Thordata, Hatois). Override with `PROXY_LIST_URLS`.
2. **Verify** — every candidate is smoke-tested with a real `yt-dlp --simulate`
   run against a public YouTube video (raw CONNECT probes pass proxies that
   break YouTube's TLS/API handshake, so only yt-dlp is ground truth).
   Verified proxies are cached to a temp file and survive restarts.
3. **Rotate round-robin** — `--proxy` is injected per-yt-dlp-call (including
   YouTube, since a working proxy defeats the datacenter bot-check), and
   re-probed after `PROXY_POOL_TTL`. `YTDLP_PROXY`, if set, wins exclusively.

Seeds + verified cache are probed first so a working pool exists even when the
public lists have rotated to junk. All traffic relayed through these free
proxies is **public yt-dlp requests only** — never app traffic or credentials —
and every entry is validated as `host:port` before use.

## License

MIT
