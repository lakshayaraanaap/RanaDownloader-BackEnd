const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");
const os = require("os");
const http = require("http");
const https = require("https");
const logger = require("./logger");

const execFileAsync = promisify(execFile);

// Threat-model note: we only ever send *public* yt-dlp requests through these
// free proxies (never app traffic, never credentials). The proxy strings are
// validated to ip:port[/user:pass] so arbitrary URLs can't be injected.

// Aggregate every maintained free HTTP proxy list the operator can use.
// Discovery runs QUALITY-FIRST: site-tested / connectivity-checked lists come
// first so they land inside the probe cap (PROXY_LIST_PROBE_CAP) before the
// large raw lists that are mostly dead. Override entirely via PROXY_LIST_URLS.
const PROXY_LIST_URLS = [
  // Site-tested lists (Vann-Dev): proxies verified against the exact targets
  // the app downloads from — highest value.
  "https://raw.githubusercontent.com/Vann-Dev/proxy-list/main/proxies/http-tested/youtube.txt",
  "https://raw.githubusercontent.com/Vann-Dev/proxy-list/main/proxies/http-tested/tiktok.txt",
  "https://raw.githubusercontent.com/Vann-Dev/proxy-list/main/proxies/http-tested/instagram.txt",
  // Connectivity-checked list.
  "https://raw.githubusercontent.com/ClearProxy/checked-proxy-list/main/http/raw/all.txt",
  // Raw aggregators.
  "https://raw.githubusercontent.com/Vann-Dev/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt",
  "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/Thordata/awesome-free-proxy-list/main/proxies/http.txt",
  "https://raw.githubusercontent.com/Hatois/free-proxy-list/main/proxies.txt",
];

const SOURCES_ENV = process.env.PROXY_LIST_URLS || "";
const PROXY_LIST = (SOURCES_ENV ? SOURCES_ENV.split(",").filter(Boolean) : PROXY_LIST_URLS);

// How many proxies we keep in our live pool. Free proxies are scarce — a small,
// reliable pool beats a large, stale one.
const POOL_TARGET = parseInt(process.env.PROXY_POOL_SIZE, 10) || 5;
// Hard budget (ms) for a single refresh. Free-proxy probing is slow (many dead
// entries time out), so we bound it to keep startup and refresh snappy. Free
// lists are low-yield for yt-dlp (~8% pass the real YouTube smoke test), so the
// budget must be generous enough for the concurrent probe pool to actually fill
// POOL_TARGET with live proxies — otherwise the pool stays thin and every
// datacenter-IP request falls back to a doomed direct call.
const REFRESH_BUDGET_MS = parseInt(process.env.PROXY_REFRESH_BUDGET, 10) || 120000;

// Whether proxy routing is force-disabled (e.g. YTDLP_PROXY already set manually).
const FORCE_OFF = /^(1|true|yes)$/i.test(process.env.PROXY_POOL_OFF || "");

// Cache file so known-good proxies survive list rotation & process restarts.
const CACHE_FILE = process.env.PROXY_CACHE_FILE || path.join(os.tmpdir(), "ytdlp-proxy-pool.json");
// Number of viable cached proxies we hold onto across refreshes.
const CACHE_HOLD = parseInt(process.env.PROXY_CACHE_HOLD, 10) || 12;

// Seed list — manually verified against YouTube+yt-dlp (youtube-tested list,
// 2026-08-27). These get probed first on every refresh so we always have solid
// candidates even when the public lists rotate to junk. Free proxies die fast,
// so this is a broad reservoir — the live pool only keeps ones that pass the
// yt-dlp smoke test at refresh time.
const SEED_PROXIES = [
  "199.7.149.96:3128",
  "64.112.184.210:3128",
  "199.7.149.90:3128",
  "103.211.103.170:3128",
  "14.139.235.82:3128",
  "95.3.69.222:8080",
  "103.237.102.191:11111",
  "181.39.25.196:8118",
  "159.223.52.199:3128",
  "5.129.228.92:443",
  "103.82.20.76:8080",
  "190.97.236.129:999",
  "163.181.207.214:9999",
  "163.181.207.226:9999",
  "103.177.118.145:8118",
  "37.59.125.131:8888",
  "88.99.253.36:2082",
  "34.94.46.8:80",
  "190.97.236.128:999",
  "47.81.56.193:8888",
  "65.108.203.35:18080",
  "202.28.194.139:31280",
  "181.215.18.40:8181",
  "95.211.174.135:3128",
  "153.80.240.37:8080",
  "130.110.103.245:3128",
  "117.236.124.166:3128",
];

let pool = [];            // working proxy URL strings
let lastRefresh = 0;
let lastEmptyAttempt = 0;
let refreshCount = 0;
let refreshPromise = null;

// Proxies that recently failed a real request go into a short cooldown so
// round-robin rotation doesn't keep handing out the same dead proxy while a
// better one sits unused. Exposing them here lets the media pipeline report a
// concrete failure back instead of only trusting the (expensive) warm-up probe.
const failedAt = new Map(); // proxyUrl -> timestamp when it was marked dead
const PROXY_COOLDOWN_LASTS = 45 * 1000;
function markProxyFailed(url) {
  failedAt.set(url, Date.now());
  // Drop it from the live pool too, so rotation stops serving it immediately;
  // the next refresh re-probes everything and it can come back if it recovers.
  pool = pool.filter((u) => u !== url);
}
function isInCooldown(url) {
  const t = failedAt.get(url);
  return !!t && Date.now() - t < PROXY_COOLDOWN_LASTS;
}

// ---- persistent cache ---------------------------------------------------------

function readCache() {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const data = JSON.parse(fs.readFileSync(CACHE_FILE, "utf8"));
      if (Array.isArray(data)) return data.filter((u) => toHttpUrl(u)).slice(0, CACHE_HOLD);
    }
  } catch {}
  return [];
}

function writeCache(urls) {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(urls.slice(0, CACHE_HOLD), null, 2), { mode: 0o600 });
  } catch {}
}

// ---- validation -------------------------------------------------------------

// Accepts "ip:port", "host:port", "user:pass@host:port". Rejects everything else.
const PROXY_RE = /^(?:[^:@\s/]+(?::[^@\s/]*)?@)?(?:[\w.-]+|\[[0-9a-f:]+\]):\d{1,5}$/i;

function toHttpUrl(entry) {
  let s = String(entry).trim();
  // Normalize an already-prefixed value (cached entries are stored as
  // http://ip:port) down to its bare authority for validation.
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  if (!PROXY_RE.test(s)) return null;
  const port = parseInt(s.split(":").pop(), 10);
  if (!(port >= 1 && port <= 65535)) return null;
  return `http://${s}`;
}

// ---- fetching -------------------------------------------------------------

function fetchOnce(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "http:" ? http : https;
    const req = mod.get(
      url,
      { headers: { "User-Agent": "ytdlp-proxy-pool/1.0" }, timeout: 15000 },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (c) => { body += c; });
        res.on("end", () => resolve(body));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => req.destroy(new Error("timeout")));
  });
}

async function fetchCandidates() {
  const all = [];
  for (const url of PROXY_LIST) {
    try {
      const body = await fetchOnce(url);
      for (const line of body.split(/\r?\n/)) {
        const proto = /^socks[45]?:/.test(line.trim()) ? line.trim() : `http://${line.trim()}`;
        const normalized = proto.replace(/^https?:\/\//, "");
        const httpUrl = toHttpUrl(normalized);
        if (httpUrl) all.push(httpUrl);
      }
    } catch (err) {
      logger.warn(`[proxyPool] source ${url} failed: ${err.message}`);
    }
  }
  // De-duplicate preserving order (most-recent list first wins).
  return Array.from(new Set(all));
}

// ---- pool management ---------------------------------------------------------

// Build the candidate set: seed proxies + cached survivors first (cheap,
// known-good), then a bounded slice of freshly-fetched list entries so the
// yt-dlp probe doesn't waste minutes on hundreds of dying proxies.
async function buildCandidateSet() {
  const fromLists = await fetchCandidates();
  const cached = readCache();
  const seeds = SEED_PROXIES.map((s) => toHttpUrl(s)).filter(Boolean);
  // Order matters: seeds & cache first so they get tested before the long tail.
  // Cap the freshly-fetched portion — beyond this, yield improves little.
  const tailLimit = parseInt(process.env.PROXY_LIST_PROBE_CAP, 10) || 60;
  return Array.from(new Set([...seeds, ...cached, ...fromLists.slice(0, tailLimit)]));
}

// The authoritative check: a real yt-dlp smoke test. Different platforms block
// different proxy IPs, so a proxy that fails YouTube may still rescue Vimeo,
// Rumble or TikTok — a proxy passes if yt-dlp extracts ANY target below. Never
// a raw socket CONNECT probe: naive tunnels misjudge proxies that break or fix
// the real TLS/API handshake per-platform.
const PROBE_YTDLP_TIMEOUT = parseInt(process.env.PROXY_YTDLP_PROBE_TIMEOUT, 10) || 25000;
const PROBE_TARGETS = [
  ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "YouTube"],
  ["https://vimeo.com/76979871", "Vimeo"],
  ["https://www.tiktok.com/@scout2015/video/6718335390845095173", "TikTok"],
];

function ytdlpProbe(proxyUrl, timeoutMs) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    (async () => {
      for (const [target] of PROBE_TARGETS) {
        if (Date.now() > deadline) break;
        try {
          await execFileAsync("yt-dlp", [
            "--proxy", proxyUrl,
            "--simulate",
            "--no-download",
            "--no-warnings",
            "--no-playlist",
            "--socket-timeout", "10",
            target,
          ], { timeout: Math.max(1, deadline - Date.now()) });
          resolve(true);
          return;
        } catch {}
      }
      resolve(false);
    })();
  });
}

async function ytdlpFilter(candidates) {
  const results = [];
  let idx = 0;
  let stop = false;
  const total = candidates.length;
  const deadline = Date.now() + REFRESH_BUDGET_MS;
  async function worker() {
    while (!stop) {
      if (Date.now() > deadline) break;
      const i = idx++;
      if (i >= total) break;
      const url = candidates[i];
      const ok = await ytdlpProbe(url, PROBE_YTDLP_TIMEOUT);
      if (process.env.PROXY_DEBUG === "1") {
        logger.info(`[proxyPool] probe ${url} -> ${ok ? "OK" : "FAIL"}`);
      }
      if (Date.now() > deadline) break;
      if (ok) {
        results.push(url);
        if (results.length >= POOL_TARGET) stop = true;
      }
    }
  }
  // Concurrent yt-dlp probes. Free-proxy lists are heavy with dead entries, so
  // fanning out lets us find live proxies within the refresh budget. Each probe
  // is a lightweight yt-dlp --simulate; a handful in parallel is safe.
  const probeWorkers = parseInt(process.env.PROXY_PROBE_WORKERS, 10) || 6;
  const workers = [];
  for (let i = 0; i < probeWorkers; i++) workers.push(worker());
  await Promise.all(workers);
  // We may have fewer than POOL_TARGET within budget — still usable.
  return results.slice(0, POOL_TARGET);
}

async function refreshPool(force) {
  if (FORCE_OFF) return;
  const now = Date.now();
  // Debounce: refresh at most once per minute unless forced, and never while a
  // refresh is already running. Always starts with whatever cache we have.
  if (!force && now - lastRefresh < 60000 && pool.length > 0) return;
  if (refreshPromise) {
    // If a refresh is in flight and we already have a usable pool, just wait
    // for it (returning the promise) so callers can pick a fresh proxy.
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      refreshCount += 1;
      const candidates = await buildCandidateSet();
      logger.info(`[proxyPool] verifying ${candidates.length} candidates (cache: ${readCache().length})`);
      // yt-dlp smoke test is the authoritative filter — raw CONNECT probes pass
      // proxies that yt-dlp can't use, so we skip the CONNECT stage entirely.
      const found = await ytdlpFilter(candidates);
      const urls = found.map((u) => String(u));
      if (urls.length > 0) {
        pool = urls;
        writeCache(urls);
        lastRefresh = now;
        logger.info(`[proxyPool] pool ready: ${urls.join(", ")}`);
      } else {
        // Keep the previous pool (if any) so in-flight calls still have a proxy.
        if (pool.length === 0) logger.warn("[proxyPool] no yt-dlp-compatible proxies found");
      }
    } catch (err) {
      logger.warn(`[proxyPool] refresh error: ${err.message}`);
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

function getManualProxy() {
  try {
    const env = require("../config/env");
    if (env.YTDLP_PROXY) return env.YTDLP_PROXY;
  } catch {}
  return "";
}

// Public: returns ["--proxy", "http://...", ], or [] to go direct.
// YouTube is included (over the old "exclude YouTube" rule) because a working
// proxy is precisely what defeats the datacenter bot-check. If the operator set
// YTDLP_PROXY manually we respect that exclusively. If the pool isn't warm (or
// every member is in a post-failure cooldown) we trigger a background refresh
// and return [] so the caller still tries direct rather than failing hard.
function getProxyFlags() {
  if (FORCE_OFF) return [];
  const manual = getManualProxy();
  if (manual) return ["--proxy", manual];
  // Drop any pool member still in cooldown from this round.
  const live = pool.filter((u) => !isInCooldown(u));
  if (live.length === 0) {
    ensureWarm();
    return [];
  }
  // Stale pool → re-probe in the background (free proxies die fast).
  if (Date.now() - lastRefresh > 5 * 60 * 1000) {
    refreshPool(false).catch(() => {});
  }
  // Rotate round-robin so we don't hammer one proxy.
  const url = live[idx++ % live.length];
  return ["--proxy", url];
}

// Warm the pool lazily on first use; never blocks readiness (fire-and-forget).
// Free lists churn fast — after an empty result we back off 90s (not minutes)
// so a bad window self-heals quickly without hammering CPU/network on every call.
function ensureWarm() {
  if (FORCE_OFF) return;
  if (getManualProxy()) return;
  const now = Date.now();
  if (pool.length > 0) {
    // Background re-verify at most once per 5 minutes.
    if (now - lastRefresh > 5 * 60 * 1000) refreshPool(false).catch(() => {});
    return;
  }
  if (now - lastEmptyAttempt < 30 * 1000) return;
  lastEmptyAttempt = now;
  refreshPool(false).catch(() => {});
}

// Expose pool state for /ready so deploy-state is verifiable from outside the
// box (how many verified proxies, when the last refresh ran, etc.).
function getStatus() {
  return {
    enabled: !FORCE_OFF && !getManualProxy(),
    verified: pool.length,
    target: POOL_TARGET,
    cache: readCache().length,
    refreshCount,
    lastRefreshAgoSec: lastRefresh ? Math.round((Date.now() - lastRefresh) / 1000) : null,
    lastEmptyAttemptAgoSec: lastEmptyAttempt ? Math.round((Date.now() - lastEmptyAttempt) / 1000) : null,
    off: FORCE_OFF,
  };
}

let idx = 0;

module.exports = { getProxyFlags, ensureWarm, refreshPool, fetchCandidates, getStatus, markProxyFailed };
