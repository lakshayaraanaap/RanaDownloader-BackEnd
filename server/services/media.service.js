const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { AppError } = require("../utils/errorFormatter");
const { isValidUrl, detectPlatform, getPlatformName } = require("../utils/urlValidator");
const { assertPublicHttpUrl } = require("../utils/ssrfGuard");
const { ssrfText, ssrfToFile } = require("../utils/safeHttp");
const { limits } = require("../config/limits");
const { assertMediaDurationWithinLimit, assertAnalyzedDurationWithinLimit } = require("../utils/mediaGuards");
const { formatDuration, parseFormats } = require("../utils/mediaFormat");
const { ffmpegBin } = require("../utils/ffmpegPath");
const { DOWNLOAD_STATUS } = require("../config/constants");
const DownloadHistory = require("../models/DownloadHistory");
const logger = require("../utils/logger");

const execFileAsync = promisify(execFile);
const { ensureWarm } = require("../utils/proxyPool");
// Kick off proxy discovery in the background so the first real yt-dlp call
// already has a working proxy instead of going direct (and getting bot-gated).
ensureWarm();
const LRUCache = require("lru-cache").LRUCache;

// Metadata cache. yt-dlp info payloads can be hundreds of KB each, so the
// entry count is capped to keep worst-case retained memory bounded on
// small Render instances (TTL 1 hour).
const metadataCache = new LRUCache({
  max: 200,
  ttl: 1000 * 60 * 60 // 1 hour
});

// Cache for platform-specific download flags (base flags + auth flags + common additions)
const platformDlFlagsCache = new LRUCache({ max: 20 });

function getPlatformDlFlags(platformKey) {
  const cached = platformDlFlagsCache.get(platformKey);
  if (cached !== undefined) {
    return cached;
  }

  let flags;
  if (platformKey === "VK") {
    flags = BASE_FLAGS_NO_JRUNTIMES.slice(); // Clone the array
  } else {
    flags = BASE_FLAGS.slice(); // Clone the array
  }

  // Add auth flags (cookies only; proxy is injected fresh at call time so we
  // rotate across the live pool instead of caching one proxy per platform).
  flags.push(...getAuthFlags());

  // Add common additions for yt-dlp download
  flags.push("--concurrent-fragments", "4", "--no-mtime");

  // YouTube specific args
  if (platformKey === "YOUTUBE") {
    flags.push("--extractor-args", "youtube:player_client=web_embedded");
  }

  platformDlFlagsCache.set(platformKey, flags);
  return flags;
}

// Pre-computed paths
const path = require("path");
const UPLOADS_DIR = path.join(__dirname, "..", "uploads");

// yt-dlp base flags. "--ffmpeg-location" is only passed when FFMPEG_PATH is
// configured; otherwise yt-dlp resolves ffmpeg from the system PATH.
const BASE_FLAGS = [
  "--js-runtimes", "node",
  // Loads yt-dlp's official EJS challenge-solver component (YouTube/VK player
  // challenges). Override via YTDLP_REMOTE_COMPONENTS=off to disable.
  ...(process.env.YTDLP_REMOTE_COMPONENTS === "off" ? [] : ["--remote-components", "ejs:github"]),
  ...(require("../config/env").FFMPEG_PATH ? ["--ffmpeg-location", require("../config/env").FFMPEG_PATH] : []),
];

// Pre-computed BASE_FLAGS without --js-runtimes for VK platform
const BASE_FLAGS_NO_JRUNTIMES = (() => {
  const flags = [];
  for (let i = 0; i < BASE_FLAGS.length; i++) {
    if (BASE_FLAGS[i] === "--js-runtimes") { i++; continue; }
    flags.push(BASE_FLAGS[i]);
  }
  return flags;
})();

// Lighter weight flags for metadata extraction (no need for ffmpeg location)
const BASE_FLAGS_METADATA = [
  "--js-runtimes", "node",
  // We still need remote components for YouTube challenges in some cases
  ...(process.env.YTDLP_REMOTE_COMPONENTS === "off" ? [] : ["--remote-components", "ejs:github"]),
];

// Pre-computed BASE_FLAGS_METADATA without --js-runtimes for VK platform
const BASE_FLAGS_METADATA_NO_JRUNTIMES = (() => {
  const flags = [];
  for (let i = 0; i < BASE_FLAGS_METADATA.length; i++) {
    if (BASE_FLAGS_METADATA[i] === "--js-runtimes") { i++; continue; }
    flags.push(BASE_FLAGS_METADATA[i]);
  }
  return flags;
})();

// Auth flags - cached since env vars don't change at runtime.
// NOTE: cookies live here, but the proxy is deliberately NOT included so that
// the cached platform-download-flags don't freeze a single pool proxy. The
// proxy is injected fresh (and rotated) at each yt-dlp invocation instead.
let warnedCookiesMissing = false;

function getAuthFlags() {
  const env = require("../config/env");
  const out = [];
  if (env.YTDLP_COOKIES_FILE) {
    if (fs.existsSync(env.YTDLP_COOKIES_FILE)) {
      out.push("--cookies", env.YTDLP_COOKIES_FILE);
    } else if (!warnedCookiesMissing) {
      warnedCookiesMissing = true;
      logger.warn(`YTDLP_COOKIES_FILE is set but the file does not exist: ${env.YTDLP_COOKIES_FILE}`);
    }
  }
  return out;
}

// Fresh, rotating proxy flags for a single yt-dlp call. Applies to every
// platform including YouTube (a working proxy defeats the datacenter bot-check
// that previously forced cookies). Respects an operator-set YTDLP_PROXY.
function withProxy(flags) {
  const { getProxyFlags } = require("../utils/proxyPool");
  const pf = getProxyFlags();
  return pf.length ? [...flags, ...pf] : flags;
}

// Platform service singletons to avoid repeated requires
const serviceSingletons = {};
function getService(serviceName) {
  if (!serviceSingletons[serviceName]) {
    switch(serviceName) {
      case 'twitter': serviceSingletons[serviceName] = require("./twitter.service"); break;
      case 'pinterest': serviceSingletons[serviceName] = require("./pinterest.service"); break;
      case 'snapchat': serviceSingletons[serviceName] = require("./snapchat.service"); break;
      case 'linkedin': serviceSingletons[serviceName] = require("./linkedin.service"); break;
      case 'threads': serviceSingletons[serviceName] = require("./threads.service"); break;
      case 'instagram': serviceSingletons[serviceName] = require("./instagram.service"); break;
      case 'facebook': serviceSingletons[serviceName] = require("./facebook.service"); break;
      case 'reddit': serviceSingletons[serviceName] = require("./reddit.service"); break;
      case 'tiktok': serviceSingletons[serviceName] = require("./tiktok.service"); break;
      case 'rumble': serviceSingletons[serviceName] = require("./rumble.service"); break;
      case 'dailymotion': serviceSingletons[serviceName] = require("./dailymotion.service"); break;
      case 'bluesky': serviceSingletons[serviceName] = require("./bluesky.service"); break;
      default: serviceSingletons[serviceName] = null;
    }
  }
  return serviceSingletons[serviceName];
}

// Platform-level cached getDlFlags results to avoid recomputation
// Flags depend only on platform, not specific URL
function getCachedDlFlags(url, platformKey) {
  return getPlatformDlFlags(platformKey);
}

// Forcing yt-dlp onto the Node JS runtime makes VK's extractor return zero
// formats — its player challenge only solves under the default runtime.
// Datacenter deployments (Render) get bot-gated by YouTube/Instagram/VK;
// a logged-in cookies.txt (YTDLP_COOKIES_FILE) and optional proxy resolve it.

// baseFlagsFor and getDlFlags functions removed - functionality moved to getPlatformDlFlags


// Vimeo's web client now requires login for yt-dlp; the embed/player client
// still works anonymously, so rewrite any vimeo.com URL to its player form.
function toVimeoPlayerUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!/(^|\.)vimeo\.com$/.test(u.hostname)) return rawUrl;
    const parts = u.pathname.split("/").filter(Boolean);
    const idx = parts.findIndex((p) => /^\d{6,}$/.test(p));
    if (idx === -1) return rawUrl;
    const hash = parts[idx + 1] && /^[\w-]+$/.test(parts[idx + 1]) ? parts[idx + 1] : null;
    return `https://player.vimeo.com/video/${parts[idx]}${hash ? `?h=${hash}` : ""}`;
  } catch {
    return rawUrl;
  }
}

// Translates common yt-dlp failure signatures into a short user-facing hint.
function ytDlpFailureHint(stderr) {
  const s = String(stderr);
  if (/Sign in to confirm you.re not a bot|bot verification|confirm you're not a bot/i.test(s))
    return " YouTube is blocking this server's IP with a bot check — please try again in a few minutes.";
  if (/age.restrict|Sign in to confirm your age/i.test(s)) return " This content is age-restricted.";
  if (/geo.?restrict|not available in your country|blocked it in your country/i.test(s)) return " This content is blocked in your region.";
  if (/\b403\b/.test(s)) return " The site refused the request (HTTP 403) � this is usually temporary, try again shortly.";
  if (/\b429\b|Too Many Requests/i.test(s)) return " Rate limited by the site � wait a minute and try again.";
  if (/DRM/i.test(s)) return " This content is DRM-protected and cannot be downloaded.";
  if (/Unsupported URL/i.test(s)) return " This link format isn't recognized � paste the standard share link.";
  if (/Private video|private/i.test(s)) return " This content is private.";
  return "";
}

// VK's video_ext.php embed/share links carry the video as oid/id query
// params; yt-dlp only understands the canonical vk.com/video<oid>_<id> form.
function normalizeVkUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    if (!/(^|\.)(vk\.com|vkvideo\.ru|vk\.ru)$/.test(u.hostname)) return rawUrl;
    if (!u.pathname.startsWith("/video_ext.php")) return rawUrl;
    const oid = u.searchParams.get("oid");
    const id = u.searchParams.get("id");
    if (!oid || !id) return rawUrl;
    return `https://vk.com/video${oid}_${id}`;
  } catch {
    return rawUrl;
  }
}

function parseYtDlpJson(stdout) {
  // yt-dlp normally prints a single compact JSON object, but some pages
  // (e.g. rumble.com/shorts/…) emit multiple newline-separated entries.
  // Try parsing the entire output first (common case), then fall back to line-by-line.
  const trimmed = stdout.trim();
  if (trimmed) {
    try {
      return JSON.parse(trimmed);
    } catch (err) {
      // If parsing fails, try line-by-line from the end
      const lines = stdout.split("\n").map((l) => l.trim()).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        try {
          return JSON.parse(lines[i]);
        } catch {}
      }
      throw err; // Re-throw the original error if all attempts fail
    }
  }
  throw new AppError("Could not parse yt-dlp output.", 500);
}

// yt-dlp's extractor returns no thumbnails for rumble.com/shorts/ pages.
// Fall back to scraping the poster image from the page's og:image tag.
async function fetchRumbleThumb(pageUrl) {
  let html = "";
  try {
    html = await ssrfText(pageUrl, {
      timeout: 8000,
      headers: { Accept: "text/html,application/xhtml+xml" },
    });
  } catch {
    return null;
  }
  if (!html) return null;
    // Rumble renders meta tags without quoting attribute values
    // (content=https://�), so the value class must allow unquoted forms.
    const m =
      html.match(/<meta[^>]+(?:property|name)=["']?og:image["']?[^>]+content=["']?([^"'\s>]+)["']?/i) ||
      html.match(/<meta[^>]+content=["']?([^"'\s>]+)["']?[^>]+(?:property|name)=["']?og:image["']?/i);
    return m ? m[1].replace(/&amp;/g, "&") : null;
}

// YouTube answers datacenter IPs (Render/Vercel/AWS) with a "confirm you're
// not a bot" gate. Anonymous attempts are retried with progressively wider
// player-client sets before surfacing the error to the user.
const YOUTUBE_BOT_RETRY_LADDER = [
  ["--extractor-args", "youtube:player_client=tv,web_safari"],
  ["--extractor-args", "youtube:player_client=tv_simply,mweb,web_embedded"],
];

function isYoutubeBotBlock(stderr) {
  return /Sign in to confirm you.re not a bot|bot verification/i.test(String(stderr));
}

async function ytDlpGetInfo(url, platformKey) {
  // Check cache first
  const cacheKey = `${url}:${platformKey}`;
  const cached = metadataCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  // Get base flags for this platform using precomputed values for metadata extraction
  let flags;
  if (platformKey === "VK") {
    // For VK metadata extraction, we need to skip --js-runtimes flag
    flags = BASE_FLAGS_METADATA_NO_JRUNTIMES.slice(); // Clone the array
  } else {
    flags = BASE_FLAGS_METADATA.slice(); // Clone the array
  }

  // Add auth flags (cookies only; rotating proxy is injected per-call below)
  flags.push(...getAuthFlags());

  // Datacenter IPs (Render/Railway/etc.) get bot-gated by YouTube, Instagram,
  // VK and Rumble. When a verified proxy is available, route these through the
  // rotating pool from the FIRST attempt — a working proxy defeats the datacenter
  // bot-check — instead of a doomed direct call. Everything else stays direct
  // first (fast on non-datacenter deploys) and falls back to a proxy on failure.
  const { getProxyFlags, markProxyFailed } = require("../utils/proxyPool");
  const proxyOnFirstTry = ["RUMBLE", "YOUTUBE", "INSTAGRAM", "VK"].includes(platformKey)
    ? getProxyFlags()
    : [];
  const firstFlags = proxyOnFirstTry.length ? [...flags, ...proxyOnFirstTry] : flags;

  const run = (ff, timeout) =>
    execFileAsync("yt-dlp", [
      ...ff,
      "--dump-json",
      "--no-download",
      "--no-warnings",
      "--no-playlist",
      url,
    ], { timeout, maxBuffer: 10 * 1024 * 1024 });

  // Build the ordered attempts. Later attempts only run after earlier ones fail,
  // so a successful direct hit (non-datacenter deploy) is never delayed.
  const attemptList = [];
  attemptList.push({ flags: firstFlags, timeout: 45000 });
  if (platformKey === "YOUTUBE") {
    // YouTube: run the wide player-client ladder against SEVERAL distinct fresh
    // rotating proxies (then direct as a final fallback). Free proxy pools die
    // fast, so retrying only one proxy is often not enough — cycling raises the
    // odds a live one is reached. Each failed proxy is reported back to the pool
    // so rotation stops handing it out.
    const seen = new Set();
    const maxProxyTries = 3;
    for (let round = 0; round < maxProxyTries; round++) {
      const pf = getProxyFlags();
      if (!pf.length) break;
      const proxyUrl = pf[pf.length - 1];
      if (seen.has(proxyUrl)) continue;
      seen.add(proxyUrl);
      for (const rung of YOUTUBE_BOT_RETRY_LADDER) {
        attemptList.push({ flags: [...flags, ...pf, ...rung], timeout: 60000, proxyUrl });
      }
    }
    // Final direct attempt (in case the server IP is fine and only the proxies
    // are bad — or the earlier direct attempt was pre-empted by a proxy).
    attemptList.push({ flags: [...flags], timeout: 45000 });
  } else if (proxyOnFirstTry.length === 0) {
    // Any other platform: a failed direct attempt is usually a datacenter IP
    // block rather than a content problem — retry once on a fresh rotating
    // proxy before reporting failure.
    const freshProxy = getProxyFlags();
    if (freshProxy.length) {
      attemptList.push({ flags: [...flags, ...freshProxy], timeout: 60000, proxyUrl: freshProxy[freshProxy.length - 1] });
    }
  }

  let lastErr = null;
  for (const attempt of attemptList) {
    try {
      const { stdout } = await run(attempt.flags, attempt.timeout);
      const result = parseYtDlpJson(stdout);
      metadataCache.set(cacheKey, result);
      return result;
    } catch (err) {
      lastErr = err;
      if (attempt.proxyUrl) markProxyFailed(attempt.proxyUrl);
      const route = attempt.proxyUrl ? `via proxy ${attempt.proxyUrl}` : "direct";
      logger.warn(`yt-dlp metadata ${platformKey} ${route} failed: ${(err.stderr || err.message || "").slice(0, 160)}`);
    }
  }
  throw lastErr;
}

async function fetchMetadata(url) {
  const platformKey = detectPlatform(url);
  if (!platformKey) {
    throw new AppError(
      "Unsupported platform. Supported: YouTube, Facebook, Twitter/X, Pinterest, Instagram, Reddit, LinkedIn, Threads, Snapchat, ShareChat, TikTok, Vimeo, Dailymotion, Twitch, Bilibili, VK, Rumble, Bluesky, Loom, Newgrounds, Ok.ru, Rutube, SoundCloud, Streamable, Tumblr",
      400
    );
  }
  if (platformKey === "VIMEO") url = toVimeoPlayerUrl(url);
  if (platformKey === "VK") url = normalizeVkUrl(url);

  const platformName = getPlatformName(platformKey);

  // Use custom scraper for Twitter (bypasses yt-dlp's broken guest token)
  if (platformKey === "TWITTER") {
    const { getTwitterInfo } = require("./twitter.service");
    const twitterInfo = await getTwitterInfo(url);
    return twitterInfo;
  }

  // Pinterest: CSRF scraper for images + yt-dlp for videos
  if (platformKey === "PINTEREST") {
    const { getPinInfo } = require("./pinterest.service");
    let pinInfo = null;
    try { pinInfo = await getPinInfo(url); } catch {}

    let videoInfo = null;
    try { videoInfo = await ytDlpGetInfo(url, platformKey); } catch {}

    const parsedPin = videoInfo
      ? parseFormats(videoInfo.formats || [], videoInfo.duration)
      : { videoFormats: [], audioFormats: [] };
    const formats = parsedPin.videoFormats;
    const audioFormats = parsedPin.audioFormats;
    const images = pinInfo?.images || [];

    if (formats.length === 0 && images.length === 0) {
      throw new AppError("Failed to fetch Pinterest pin. The pin may have been deleted or is private.", 400);
    }

    return {
      title: pinInfo?.title || videoInfo?.title || `Pinterest Pin`,
      thumbnail: pinInfo?.thumbnail || videoInfo?.thumbnail || null,
      duration: pinInfo?.duration || (videoInfo?.duration ? formatDuration(videoInfo.duration) : null),
      author: pinInfo?.author || videoInfo?.uploader || null,
      platform: "Pinterest",
      platformKey: "PINTEREST",
      url,
      formats,
      audioFormats,
      images,
    };
  }

  // Snapchat: Puppeteer-only (no public API, yt-dlp unsupported) � public profiles/stories
  if (platformKey === "SNAPCHAT") {
    const { getSnapchatInfo } = require("./snapchat.service");
    const snap = await getSnapchatInfo(url);
    return snap;
  }

  // LinkedIn: custom scraper for lnkd.in and --y1c URLs that yt-dlp can't handle
  if (platformKey === "LINKEDIN") {
    const { getLinkedInInfo } = require("./linkedin.service");
    const linkedinInfo = await getLinkedInInfo(url);
    return linkedinInfo;
  }

  // Threads: custom scraper (Meta-owned, Instagram-like infrastructure)
  if (platformKey === "THREADS") {
    const { getThreadsInfo } = require("./threads.service");
    try {
      return await getThreadsInfo(url);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        `Failed to fetch Threads post. Error: ${err.message}`,
        400
      );
    }
  }

  // Bluesky: public AppView API for image posts + yt-dlp for video posts
  if (platformKey === "BLUESKY") {
    const { getBlueskyInfo } = require("./bluesky.service");
    let bskyImages = null;
    try { bskyImages = await getBlueskyInfo(url); } catch (err) {
      logger.info(`Bluesky image fetch failed, trying yt-dlp: ${err.message}`);
    }

    let videoInfo = null;
    try { videoInfo = await ytDlpGetInfo(url, platformKey); } catch {}
    // Image-only posts make yt-dlp fail � that's expected, not an error.
    const parsedVideo = videoInfo
      ? parseFormats(videoInfo.formats || [], videoInfo.duration)
      : { videoFormats: [], audioFormats: [] };
    const images = bskyImages?.images || [];

    if (!videoInfo && images.length === 0) {
      throw new AppError(
        "Could not fetch this Bluesky post. It may contain only text, or the link may be invalid.",
        400
      );
    }

    return {
      title: bskyImages?.title || videoInfo?.title || "Bluesky Post",
      thumbnail: bskyImages?.thumbnail || videoInfo?.thumbnail || null,
      duration: videoInfo?.duration ? formatDuration(videoInfo.duration) : null,
      author: bskyImages?.author || videoInfo?.uploader || null,
      platform: "Bluesky",
      platformKey: "BLUESKY",
      url,
      formats: parsedVideo.videoFormats,
      audioFormats: parsedVideo.audioFormats,
      images,
    };
  }

  // Reddit: custom scraper via embed + DASH manifest (Reddit blocks API/scraping)
  if (platformKey === "REDDIT") {
    const { getRedditInfo } = require("./reddit.service");
    return await getRedditInfo(url);
  }

  // ShareChat: plain-HTTP scraper � post pages embed schema.org JSON-LD with
  // direct CDN media URLs (no browser needed)
  if (platformKey === "SHARECHAT") {
    const { getShareChatInfo } = require("./sharechat.service");
    return await getShareChatInfo(url);
  }

  // TikTok: tikwm API (TikTok blocks this network; the API also strips the
  // watermark and resolves region-locked CDN links)
  if (platformKey === "TIKTOK") {
    const { getTikTokInfo } = require("./tiktok.service");
    return await getTikTokInfo(url);
  }

  // Rumble: yt-dlp first (fast where the network allows), then a browser-based
  // extractor — Rumble's Cloudflare wall 403s plain HTTP clients on some IPs,
  // and only a real Chrome gets through to the embedJS player config.
  if (platformKey === "RUMBLE") {
    try {
      const info = await ytDlpGetInfo(url, platformKey);
      const parsed = parseFormats(info.formats || [], info.duration);
      let thumbnail = info.thumbnail || null;
      const images = [];
      if (!thumbnail) thumbnail = await fetchRumbleThumb(url);
      if (thumbnail) {
        images.push({
          itag: "thumb_0",
          quality: "Thumbnail",
          label: "Thumbnail",
          ext: "jpg",
          size: null,
          contentLength: 0,
          fps: null,
          vcodec: null,
          acodec: null,
          abr: null,
          audio_channels: null,
          type: "image",
          mediaType: "image",
          thumbnail,
          _directUrl: thumbnail,
          _largeUrl: thumbnail,
          width: null,
          height: null,
        });
      }
      return {
        title: info.title || "Rumble video",
        thumbnail,
        duration: info.duration ? formatDuration(info.duration) : null,
        author: info.uploader || null,
        platform: "Rumble",
        platformKey: "RUMBLE",
        url,
        formats: parsed.videoFormats,
        audioFormats: parsed.audioFormats,
        images,
      };
    } catch (err) {
      logger.info(`Rumble yt-dlp failed (${(err.stderr || err.message || "").slice(0, 120)}) — falling back to browser extraction`);
    }
    const { getRumbleInfo } = require("./rumble.service");
    return await getRumbleInfo(url);
  }

  // Instagram: merge custom scraper (images/title) + yt-dlp (DASH video formats)
  // Instagram reels now use DASH-only streaming � the custom scraper cannot produce
  // a standalone progressive URL, so yt-dlp is the reliable source for video formats.
  if (platformKey === "INSTAGRAM") {
    const { getInstagramInfo } = require("./instagram.service");

    // Both sources are independent — run them concurrently so total wall time
    // is max(scraper, yt-dlp) instead of their sum.
    const [igRes, ytRes] = await Promise.allSettled([
      getInstagramInfo(url),
      ytDlpGetInfo(url, platformKey),
    ]);
    const igResult = igRes.status === "fulfilled" ? igRes.value : null;
    if (igRes.status === "rejected") {
      logger.info(`Instagram custom scraper failed: ${igRes.reason?.message || igRes.reason}`);
    }
    const info = ytRes.status === "fulfilled" ? ytRes.value : null;
    if (ytRes.status === "rejected") {
      logger.info(`Instagram yt-dlp failed: ${ytRes.reason?.message || ytRes.reason}`);
    }

    const pf = info ? parseFormats(info.formats || [], info.duration) : { videoFormats: [], audioFormats: [] };
    const formats = pf.videoFormats.length > 0 ? pf.videoFormats : (igResult?.formats || []);
    const audioFormats = pf.audioFormats.length > 0 ? pf.audioFormats : (igResult?.audioFormats || []);
    const images = igResult?.images || [];

    if (info || (igResult && (images.length > 0 || formats.length > 0))) {
      return {
        title: info?.title || igResult?.title || "Instagram post",
        thumbnail: info?.thumbnail || igResult?.thumbnail || (images[0]?.thumbnail) || null,
        duration: info?.duration ? formatDuration(info.duration) : null,
        author: info?.uploader || igResult?.author || null,
        platform: "Instagram",
        platformKey: "INSTAGRAM",
        url,
        formats,
        videoFormats: formats,
        audioFormats,
        images,
      };
    }

    throw new AppError(
      "No media found in this Instagram post. It may be private, deleted, or region-blocked — Instagram requires authentication for most content.",
      400
    );
  }

  // Facebook: yt-dlp first (fast, handles public videos/reels), custom scraper for images fallback
  // The Puppeteer/HTTP custom scraper is slow (30s+), and yt-dlp handles public Facebook
  // content without cookies � so yt-dlp must run first to stay within the frontend timeout.
  if (platformKey === "FACEBOOK") {
    const { getFacebookInfo } = require("./facebook.service");
    let info = null;
    let fbResult = null;

    // Try yt-dlp first (with retries — "Cannot parse data" is intermittent)
    for (let attempt = 0; attempt < 2 && !info; attempt++) {
      try {
        info = await ytDlpGetInfo(url, platformKey);
      } catch (err) {
        logger.info(`Facebook yt-dlp attempt ${attempt + 1} failed: ${err.message}`);
      }
    }
    if (!info) {
      logger.info("Facebook yt-dlp failed, trying custom scraper");
      // Photo posts and login-walled videos are only reachable via the
      // HTTP/Puppeteer scraper; bound it so analyze stays responsive.
      try {
        fbResult = await Promise.race([
          getFacebookInfo(url),
          new Promise((_, reject) =>
            setTimeout(() => reject(new AppError("Facebook scraping timed out (60s) - try again", 400)), 60000)
          ),
        ]);
      } catch (err) {
        logger.info(`Facebook custom scraper failed: ${err.message}`);
      }
    }

    if (info || fbResult) {
      const pf = info ? parseFormats(info.formats || [], info.duration) : { videoFormats: [], audioFormats: [] };
      const formats = pf.videoFormats.length > 0 ? pf.videoFormats : (fbResult?.formats || []);
      const audioFormats = pf.audioFormats.length > 0 ? pf.audioFormats : (fbResult?.audioFormats || []);
      const images = fbResult?.images || [];

      // Image section = video thumbnail when yt-dlp succeeded (no post images scraped)
      if (images.length === 0 && info?.thumbnail) {
        images.push({
          itag: "thumb_0",
          quality: "Thumbnail",
          label: "Thumbnail",
          ext: "jpg",
          size: null,
          contentLength: 0,
          fps: null,
          vcodec: null,
          acodec: null,
          abr: null,
          audio_channels: null,
          type: "image",
          mediaType: "image",
          thumbnail: info.thumbnail,
          _directUrl: info.thumbnail,
          _largeUrl: info.thumbnail,
          width: null,
          height: null,
        });
      }

      const isLoginWall = !info && (!fbResult?.title || (fbResult.title || "").toLowerCase().includes("log in") || (fbResult.title || "").toLowerCase().includes("sign up"));
      if (info || (!isLoginWall && (images.length > 0 || formats.length > 0))) {
        return {
          title: info?.title || fbResult?.title || "Facebook post",
          thumbnail: info?.thumbnail || fbResult?.thumbnail || (images[0]?.thumbnail) || null,
          duration: info?.duration ? formatDuration(info.duration) : null,
          author: info?.uploader || fbResult?.author || null,
          platform: "Facebook",
          platformKey: "FACEBOOK",
          url,
          formats,
          videoFormats: formats,
          audioFormats,
          images,
        };
      }
    }

    throw new AppError(
      "This Facebook content requires a Facebook login and cannot be downloaded anonymously.",
      400
    );
  }

  let info;
  let ytDlpError = null;
  let ytDlpSuccess = false;

  try {
    // VK's anti-bot intermittently serves an empty format list to anonymous
    // requests � retrying with backoff almost always gets through.
    const maxAttempts = platformKey === "VK" ? 3 : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        info = await ytDlpGetInfo(url, platformKey);
        ytDlpSuccess = true;
        break;
      } catch (err) {
        if (attempt >= maxAttempts || !/No video formats found/i.test(String(err.stderr || ""))) {
          ytDlpError = err;
          break;
        }
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  } catch (err) {
    ytDlpError = err;
  }

  // If yt-dlp succeeded, process the result directly
  if (ytDlpSuccess && info) {
    const allFormats = info.formats || [];
    const { videoFormats, audioFormats } = parseFormats(allFormats, info.duration);

    // Bilibili serves metadata anonymously but gates the stream URLs behind login
    // for most videos — surface that clearly instead of an empty analysis.
    if (platformKey === "BILIBILI" && videoFormats.length === 0) {
      throw new AppError(
        "This Bilibili video requires a login and cannot be downloaded anonymously.",
        400
      );
    }

    let thumbnail =
      info.thumbnail ||
      info.thumbnails?.[info.thumbnails.length - 1]?.url ||
      null;
    if (!thumbnail && platformKey === "RUMBLE") {
      thumbnail = await fetchRumbleThumb(url);
    }

    let images = [];
    if (info.thumbnails && Array.isArray(info.thumbnails) && info.thumbnails.length > 0) {
      images = info.thumbnails
        .filter((t) => t.url)
        .map((t, i) => ({
          itag: `thumb_${i}`,
          quality: t.id || `Thumbnail ${i + 1}`,
          label: t.width && t.height ? `Thumbnail ${t.width}x${t.height}` : `Thumbnail ${i + 1}`,
          ext: "jpg",
          size: null,
          contentLength: 0,
          fps: null,
          vcodec: null,
          acodec: null,
          abr: null,
          audio_channels: null,
          type: "image",
          mediaType: "image",
          thumbnail: t.url,
          _directUrl: t.url,
          _largeUrl: t.url,
          width: t.width || null,
          height: t.height || null,
        }));
    }
    if (images.length === 0 && thumbnail) {
      images = [{
        itag: "thumb_0",
        quality: "Thumbnail",
        label: "Thumbnail",
        ext: "jpg",
        size: null,
        contentLength: 0,
        fps: null,
        vcodec: null,
        acodec: null,
        abr: null,
        audio_channels: null,
        type: "image",
        mediaType: "image",
        thumbnail,
        _directUrl: thumbnail,
        _largeUrl: thumbnail,
        width: null,
        height: null,
      }];
    }

    return {
      title: info.title || null,
      thumbnail,
      duration: formatDuration(info.duration),
      author: info.uploader || info.channel || null,
      platform: platformName,
      platformKey,
      url,
      formats: videoFormats,
      audioFormats,
      images,
    };
  }

  // If yt-dlp failed, surface a targeted error (or the raw failure)
  if (ytDlpError) {
    throw ytDlpError;
  }

  // If we get here without ytDlpSuccess being true and without throwing an error,
  // it means both yt-dlp and Cobalt failed silently - throw a generic error
  if (ytDlpError) {
    const stderr = ytDlpError.stderr || ytDlpError.message || "";
    if (platformKey === "FACEBOOK") {
      throw new AppError(
        "This Facebook video requires a Facebook login and cannot be downloaded anonymously.",
        400
      );
    }
    if (platformKey === "INSTAGRAM") {
      throw new AppError(
        "This Instagram content requires an Instagram login and cannot be downloaded anonymously.",
        400
      );
    }
    // Dailymotion blocks datacenter/server IPs on its scraping endpoints —
    // fall back to the player metadata API, which mirrors the embedded player.
    if (platformKey === "DAILYMOTION") {
      logger.info("Dailymotion: yt-dlp failed — trying player metadata API fallback");
      const { getDailymotionInfo } = require("./dailymotion.service");
      return await getDailymotionInfo(url);
    }
    // VK and other sites serve a "please log in" page when rate-limiting
    // anonymous requests � that must not be misread as a cookies problem.
    if (/\b429\b|Too Many Requests|rate.?limit/i.test(stderr)) {
      throw new AppError(
        `${platformName} is rate-limiting requests right now. Wait a minute and try again.`,
        429
      );
    }
    if (/No video formats found/i.test(stderr) && platformKey === "VK") {
      // Last resort: render the video_ext.php embed in a real browser and
      // capture whatever media URLs the player requests. Works when yt-dlp's
      // extractor gets an empty format list but the web player still plays.
      try {
        const { scrapeUrl } = require("./browser.service");
        const embedUrl = url.replace(/\/video(-?\d+)_(\d+)/, "/video_ext.php?oid=$1&id=$2") + "&hd=2&autoplay=1";
        const targets = [url, embedUrl];
        const found = [];
        const seenUrls = new Set();
        let thumb = null;
        for (const target of targets) {
          try {
            const media = await scrapeUrl(target, { timeout: 40000 });
            if (!thumb) thumb = media.thumbnail || null;
            for (const v of media.videos || []) {
              const vUrl = typeof v === "string" ? v : v.url;
              if (!vUrl || seenUrls.has(vUrl)) continue;
              if (!/^https?:\/\//.test(vUrl)) continue;
              if (/\.m3u8|\.mp4|uvk\.vk\.com|userapi\.com/i.test(vUrl)) {
                seenUrls.add(vUrl);
                found.push({ url: vUrl, hls: /\.m3u8/i.test(vUrl) });
              }
            }
          } catch {}
          if (found.length > 0) break;
        }
        if (found.length > 0) {
          logger.info(`VK browser fallback captured ${found.length} media URL(s)`);
          const formats = found.map((f, i) => ({
            itag: `vk_fb_${i}`,
            quality: f.hls ? "Best available" : "Original",
            label: f.hls ? "Best available (HLS)" : "Original",
            ext: "mp4",
            size: null,
            contentLength: 0,
            fps: null,
            vcodec: f.hls ? "h264" : null,
            acodec: f.hls ? "aac" : null,
            abr: null,
            audio_channels: f.hls ? 2 : null,
            type: "video+audio",
            mediaType: "video",
            thumbnail: null,
            _directUrl: f.url,
            _largeUrl: f.url,
            _hls: f.hls,
          }));
          let thumbnail = thumb;
          if (!thumbnail) {
            try {
              const media0 = await scrapeUrl(url, { timeout: 20000 });
              thumbnail = media0.thumbnail || null;
            } catch {}
          }
          return {
            title: "VK video",
            thumbnail,
            duration: null,
            author: null,
            platform: "VK",
            platformKey: "VK",
            url,
            _vkBrowserFallback: true,
            formats,
            audioFormats: [{
              itag: "vk_audio",
              quality: "Audio (from video)",
              label: "Audio (from video)",
              ext: "m4a",
              size: null,
              contentLength: 0,
              fps: null,
              vcodec: "none",
              acodec: "aac",
              abr: null,
              audio_channels: 2,
              type: "audio",
              mediaType: "audio",
              thumbnail,
              _directUrl: found[0].url,
              _largeUrl: found[0].url,
              _hls: found[0].hls,
            }],
            images: [],
          };
        }
      } catch (fbErr) {
        logger.warn(`VK browser fallback failed: ${fbErr.message}`);
      }
      throw new AppError(
        "VK served no playable streams for this video. Many VK videos require a VK login or are region-locked outside Russia — try again later or use a different video.",
        400
      );
    }
    // YouTube: a bot-verification / datacenter-IP gate is not a content
    // permission problem. Catch it FIRST so the generic "(login|authentication)"
    // rule below doesn't misreport it as "content requires a login" — that's
    // misleading and gives the frontend no path forward.
    if (platformKey === "YOUTUBE" &&
        /Sign in to confirm you'.re not a bot|bot verification|verify you are a human|bot check|Sign in to continue|authentication required by YouTube/i.test(stderr)) {
      throw new AppError(
        "YouTube is blocking this server's network with a bot verification right now. This is an anti-bot gate, not a content permission issue — try again in a few minutes, or set YTDLP_COOKIES_FILE / a working proxy for a permanent fix.",
        429
      );
    }
    if (stderr.includes("cookies") || stderr.includes("login") || stderr.includes("authentication") || stderr.includes("Cannot parse data") || stderr.includes("Could not copy") || stderr.includes("Please log in") || stderr.includes("login required")) {
      throw new AppError(
        `This ${platformName} content requires a login and cannot be downloaded anonymously.`,
        400
      );
    }
    if (stderr.includes("No video could be found") || stderr.includes("No video")) {
      throw new AppError(
        `No video found in this ${platformName} post. The content may not contain video, or it may require authentication.`,
        400
      );
    }
    throw new AppError(
      `Failed to fetch video info from ${platformName}.${ytDlpFailureHint(stderr)} The content may be private, age-restricted, or temporarily unavailable.`,
      400
    );
  }

  // If we get here without ytDlpSuccess being true and without throwing an error,
  // it means both yt-dlp and Cobalt failed silently - throw a generic error
  throw new AppError(
    `Failed to fetch video info from ${platformName}. The content may be private, age-restricted, or temporarily unavailable.`,
    400
  );
}

const analyzeUrl = async (userId, url) => {
  if (!isValidUrl(url)) {
    throw new AppError("Invalid URL provided", 400);
  }

  const metadata = await fetchMetadata(url);

  // Reject over-long media before any download work is started.
  assertAnalyzedDurationWithinLimit(metadata.duration);

  const analysisResult = {
    ...metadata,
    status: DOWNLOAD_STATUS.ANALYZED,
    note: "Respect platform terms of service and copyright laws.",
  };

  // Session cookies scraped by platform services are strictly for internal
  // re-fetching during downloads and must never reach API consumers.
  delete analysisResult._cookies;

  let historyId = null;
  if (userId) {
    const historyEntry = await DownloadHistory.create({
      userId,
      originalUrl: url,
      platform: metadata.platform,
      title: metadata.title,
      thumbnail: metadata.thumbnail,
      status: DOWNLOAD_STATUS.ANALYZED,
    });
    historyId = historyEntry._id;
  }

  return { analysis: analysisResult, historyId };
};

const getStreamInternal = async (url, quality, mode = "video", extra = {}) => {
  // Extract platformKey from extra if provided (to avoid redetection)
  let platformKey = extra.platformKey;
  const isPlatformProvided = !!platformKey;

  // Validate URL if not already validated
  if (!extra._urlValidated) {
    if (!isValidUrl(url)) {
      throw new AppError("Invalid URL provided", 400);
    }
    // Mark as validated to avoid re-validation
    extra._urlValidated = true;
  }

  // A pre-resolved CDN URL may be supplied by the caller (POST /api/download
  // body). It is fetched server-side, so it must pass the SSRF guard.
  if (extra.mediaUrl) {
    await assertPublicHttpUrl(extra.mediaUrl);
  }

  // Detect platform if not provided
  if (!isPlatformProvided) {
    platformKey = detectPlatform(url);
    if (!platformKey) {
      throw new AppError(
        "Unsupported platform. Supported: YouTube, Facebook, Twitter/X, Pinterest, Instagram, Reddit, LinkedIn, Threads, ShareChat, TikTok, Vimeo, Dailymotion, Twitch, Bilibili, VK, Rumble, Bluesky",
        400
      );
    }
  }

  // Normalize URL for specific platforms if not already normalized
  if (!extra._urlNormalized) {
    if (platformKey === "VIMEO") url = toVimeoPlayerUrl(url);
    if (platformKey === "VK") url = normalizeVkUrl(url);
    // Mark as normalized to avoid re-normalization
    extra._urlNormalized = true;
  }

  // Use pre-computed uploads directory
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }

  // Use cached metadata if provided (from analyze step)
  const metadata = extra.metadata;

  const uid = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // Direct download for Twitter (bypass yt-dlp)
  if (platformKey === "TWITTER") {
    const twitterService = getService('twitter');
    const { getTwitterInfo, downloadTwitterFile } = twitterService;
    // Use cached metadata if available, otherwise fetch fresh
    const twitterInfo = metadata && metadata.platformKey === "TWITTER" ? metadata : await getTwitterInfo(url);

    // Handle audio download: pull the muxed MP4 then extract audio via ffmpeg
    if (mode === "audio") {
      const matchedFormat = twitterInfo.formats.find((f) => f.quality === quality) || twitterInfo.formats[0];
      if (!matchedFormat || !matchedFormat._directUrl) {
        throw new AppError("No audio found in this tweet. It may not contain native video.", 400);
      }
      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
      try {
        await downloadTwitterFile(matchedFormat._directUrl, tmpVideo);
        const snapchatService = getService('snapchat');
        const { extractSnapchatAudio } = snapchatService;
        await extractSnapchatAudio(tmpVideo, outputPath);
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
        throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
      }
      try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
      return {
        stream: fs.createReadStream(outputPath),
        title: "download",
        format: { container: "m4a", mimeType: "audio/mp4" },
        filePath: outputPath,
      };
    }

    // Handle image download
    if (mode === "image") {
      const matchedFormat = twitterInfo.images.find((f) => f.quality === quality) || twitterInfo.images[0];
      if (!matchedFormat || !matchedFormat._directUrl) {
        throw new AppError("Could not find a matching image for this tweet", 400);
      }
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.jpg`);
      logger.info(`Twitter image download: ${matchedFormat._directUrl.substring(0, 120)}...`);
      await downloadTwitterFile(matchedFormat._directUrl, outputPath);
      return {
        stream: fs.createReadStream(outputPath),
        title: "download",
        format: { container: "jpg", mimeType: "image/jpeg" },
        filePath: outputPath,
      };
    }

    // Handle video download
    const matchedFormat = twitterInfo.formats.find((f) => f.quality === quality) || twitterInfo.formats[0];
    if (!matchedFormat || !matchedFormat._directUrl) {
      throw new AppError("Could not find a matching video format for this tweet", 400);
    }
    const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
    logger.info(`Twitter video download: ${matchedFormat._directUrl.substring(0, 120)}...`);
    await downloadTwitterFile(matchedFormat._directUrl, outputPath);
    return {
      stream: fs.createReadStream(outputPath),
      title: "download",
      format: { container: "mp4", mimeType: "video/mp4" },
      filePath: outputPath,
    };
  }

  // Direct download for Reddit (browser-scraped muxed MP4 / HLS / images)
  if (platformKey === "REDDIT") {
    const redditService = getService('reddit');
    const { getRedditInfo, downloadRedditVideo, downloadRedditImage } = redditService;
    // Use cached metadata if available, otherwise fetch fresh
    const redditInfo = metadata && metadata.platformKey === "REDDIT" ? metadata : await getRedditInfo(url);

    if (mode === "image" && redditInfo.images && redditInfo.images.length > 0) {
      const matchedImage = redditInfo.images.find((f) => f.quality === quality) || redditInfo.images[0];
      if (!matchedImage?._directUrl) throw new AppError("Could not find a matching image for this Reddit post", 400);
      const ext = matchedImage.ext || "jpg";
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
      await downloadRedditImage(matchedImage._directUrl, outputPath);
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
    }

    if (mode === "audio") {
      const matchedAudio = redditInfo.audioFormats[0];
      if (!matchedAudio?._directUrl) throw new AppError("No audio found in this Reddit post", 400);
      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.${matchedAudio._directUrl.includes(".m3u8") ? "mp4" : "m4a"}`);
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
      try {
        await downloadRedditVideo(matchedAudio._directUrl, null, tmpVideo);
        const { extractSnapchatAudio } = require("./snapchat.service");
        await extractSnapchatAudio(tmpVideo, outputPath);
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
        throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
      }
      try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "m4a", mimeType: "audio/mp4" }, filePath: outputPath };
    }

    if (!redditInfo.formats || redditInfo.formats.length === 0) {
      throw new AppError("No video found in this Reddit post", 400);
    }
    const matchedFormat = redditInfo.formats.find((f) => f.quality === quality) || redditInfo.formats[0];
    const directUrl = matchedFormat._directUrl || matchedFormat._baseVideoUrl;
    if (!directUrl) throw new AppError("Could not find a matching video format for this Reddit post", 400);
    const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
    await downloadRedditVideo(directUrl, matchedFormat._baseAudioUrl, outputPath);
    return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
  }

  // Direct download for LinkedIn (bypass yt-dlp for lnkd.in and --y1c URLs)
  if (platformKey === "LINKEDIN") {
    const linkedinService = getService('linkedin');
    const { getLinkedInInfo, downloadLinkedInFile } = linkedinService;
    // Use cached metadata if available, otherwise fetch fresh
    const linkedinInfo = metadata && metadata.platformKey === "LINKEDIN" ? metadata : await getLinkedInInfo(url);

    if (mode === "image" && linkedinInfo.images && linkedinInfo.images.length > 0) {
      const matchedImage = linkedinInfo.images.find((f) => f.quality === quality) || linkedinInfo.images[0];
      if (!matchedImage?._directUrl) throw new AppError("Could not find a matching image for this LinkedIn post", 400);
      const ext = matchedImage.ext || "jpg";
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
      await downloadLinkedInFile(matchedImage._directUrl, outputPath);
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
    }

    if (!linkedinInfo.formats || linkedinInfo.formats.length === 0) {
      throw new AppError("No video found in this LinkedIn post", 400);
    }
    const matchedFormat = linkedinInfo.formats.find((f) => f.quality === quality) || linkedinInfo.formats[0];
    if (!matchedFormat?._directUrl) throw new AppError("Could not find a matching video format for this LinkedIn post", 400);
    const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
    await downloadLinkedInFile(matchedFormat._directUrl, outputPath);
    return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
  }

  // Snapchat: Puppeteer-scraped direct download (video / image / audio-extract)
  if (platformKey === "SNAPCHAT") {
    const snapchatService = getService('snapchat');
    const { getSnapchatInfo, downloadSnapchatFile, extractSnapchatAudio } = snapchatService;

    // Pre-verified media URL from the analyze step � download EXACTLY the video
    // the user clicked (no re-scrape, so no risk of picking a different snap).
    // Client-supplied cookies must never contain control characters: they end
    // up in HTTP/ffmpeg header contexts where CRLF would inject new headers.
    const directMediaUrl = extra.mediaUrl;
    const directCookies = extra.cookies
      ? Array.from(String(extra.cookies))
          .filter((ch) => ch.charCodeAt(0) >= 32 && ch.charCodeAt(0) !== 127)
          .join("")
          .slice(0, 4096) || undefined
      : undefined;

    if (mode === "video" && directMediaUrl) {
      const { downloadSnapchatHls, removeSnapchatLogo } = require("./snapchat.service");
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
      if (directMediaUrl.includes(".m3u8")) {
        await downloadSnapchatHls(directMediaUrl, outputPath, directCookies);
        await removeSnapchatLogo(outputPath, outputPath);
      } else {
        await downloadSnapchatFile(directMediaUrl, outputPath, directCookies);
        await removeSnapchatLogo(outputPath, outputPath);
      }
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
    }

    const snapInfo = await getSnapchatInfo(url);

    if (mode === "image") {
      const matchedImage = snapInfo.images.find((f) => f.quality === quality) || snapInfo.images[0];
      if (!matchedImage?._directUrl) throw new AppError("No matching image found on this Snapchat page", 400);
      const ext = matchedImage.ext || "jpg";
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
      await downloadSnapchatFile(matchedImage._directUrl, outputPath);
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
    }

    if (mode === "audio") {
      const matchedAudio = snapInfo.audioFormats[0];
      if (!matchedAudio?._directUrl) throw new AppError("No audio found on this Snapchat page", 400);
      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
      try {
        if (matchedAudio._directUrl.includes(".m3u8")) {
          const { downloadSnapchatHls } = require("./snapchat.service");
          await downloadSnapchatHls(matchedAudio._directUrl, tmpVideo, snapInfo._cookies);
        } else {
          await downloadSnapchatFile(matchedAudio._directUrl, tmpVideo, snapInfo._cookies);
        }
        await extractSnapchatAudio(tmpVideo, outputPath);
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
        throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
      }
      try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "m4a", mimeType: "audio/mp4" }, filePath: outputPath };
    }

    const matchedFormat = snapInfo.formats.find((f) => f.quality.toLowerCase() === String(quality).toLowerCase()) || snapInfo.formats[0];
    if (!matchedFormat?._directUrl) throw new AppError("No video found on this Snapchat page", 400);
    const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
    if (matchedFormat._directUrl.includes(".m3u8")) {
      const { downloadSnapchatHls, removeSnapchatLogo } = require("./snapchat.service");
      await downloadSnapchatHls(matchedFormat._directUrl, outputPath, snapInfo._cookies);
      await removeSnapchatLogo(outputPath, outputPath);
    } else {
      const { downloadSnapchatFile, removeSnapchatLogo } = require("./snapchat.service");
      await downloadSnapchatFile(matchedFormat._directUrl, outputPath, snapInfo._cookies);
      await removeSnapchatLogo(outputPath, outputPath);
    }
    return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
  }

  // Rumble: two metadata sources — yt-dlp (no _directUrl; downloaded via the
  // generic flow below) or the browser extractor (_directUrl + optional
  // _hls). Route each to its matching downloader.
  if (platformKey === "RUMBLE") {
    const rumbleService = getService('rumble');
    const snapchatService = getService('snapchat');
    const { extractSnapchatAudio } = snapchatService;
    const info = await fetchMetadata(url);
    const pool =
      mode === "audio" ? info.audioFormats || [] :
      mode === "image" ? info.images || [] :
      info.formats || [];
    const hasDirectUrls = pool.length > 0 && pool.every((f) => f._directUrl);
    if (!hasDirectUrls && mode !== "image") {
      // yt-dlp saw the site this time — let the generic yt-dlp flow handle it.
    } else {
      const { downloadRumbleMedia, downloadRumbleFile } = rumbleService;
      const matchedFormat = pool.find((f) => String(f.quality).toLowerCase() === String(quality).toLowerCase()) || pool[0];
      if (!matchedFormat?._directUrl) throw new AppError("No downloadable media found on this Rumble page", 400);

      if (mode === "image") {
        const ext = matchedFormat.ext || "jpg";
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
        await downloadRumbleFile(matchedFormat._directUrl, outputPath);
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
      }

      if (mode === "audio") {
        const sourceFormat = info.formats[0];
        if (!sourceFormat?._directUrl) throw new AppError("No audio found in this Rumble video", 400);
        const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
        try {
          await downloadRumbleMedia(sourceFormat, tmpVideo);
          await extractSnapchatAudio(tmpVideo, outputPath);
        } catch (err) {
          try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
          try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
          throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
        }
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "m4a", mimeType: "audio/mp4" }, filePath: outputPath };
      }

      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
      await downloadRumbleMedia(matchedFormat, outputPath);
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
    }
  }

  // VK browser-fallback formats carry the _hls flag — yt-dlp cannot download
  // them (it never saw the streams), so handle them with ffmpeg/HTTP here.
  // When yt-dlp analysis worked normally, fall through to the generic flow.
  if (platformKey === "VK") {
    const rumbleService = getService('rumble');
    const snapchatService = getService('snapchat');
    const { extractSnapchatAudio } = snapchatService;
    const info = await fetchMetadata(url);
    if (!info || !info._vkBrowserFallback) {
      // Normal yt-dlp path handles these — continue below.
    } else {
      const pool =
        mode === "audio" ? info.audioFormats || [] :
        mode === "image" ? info.images || [] :
        info.formats || [];
      const matched = pool.find((f) => f.quality === quality) || pool[0];
      if (!matched?._directUrl) throw new AppError("No downloadable media found for this VK video", 400);

      const { downloadRumbleHls, downloadRumbleFile } = rumbleService;

      // Progressive MP4 → plain HTTP; HLS → ffmpeg remux
      if (mode !== "audio" && !matched._hls) {
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
        await downloadRumbleFile(matched._directUrl, outputPath);
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
      }

      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
      try {
        if (matched._hls) {
          await downloadRumbleHls(matched._directUrl, tmpVideo);
        } else {
          await downloadRumbleFile(matched._directUrl, tmpVideo);
        }
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        throw err;
      }
      if (mode === "audio") {
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
        try {
          await extractSnapchatAudio(tmpVideo, outputPath);
        } catch (err) {
          try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
          try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
          throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
        }
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "m4a", mimeType: "audio/mp4" }, filePath: outputPath };
      }
      return { stream: fs.createReadStream(tmpVideo), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: tmpVideo };
    }
  }

  // Dailymotion fallback formats come from the player metadata API (_dmFallback)
  // and carry _directUrl (+ _hls for HLS variants) — yt-dlp never saw them, so
  // handle them here. When yt-dlp analysis worked normally, fall through.
  if (platformKey === "DAILYMOTION") {
    const dailymotionService = getService('dailymotion');
    const info = await fetchMetadata(url);
    if (!info || !info._dmFallback) {
      // Normal yt-dlp path handles these — continue below.
    } else {
      const pool =
        mode === "audio" ? info.audioFormats || [] :
        mode === "image" ? info.images || [] :
        info.formats || [];
      const matched = pool.find((f) => f.quality === quality) ||
        (mode === "image" ? pool[0] : pool.find((f) => !f._hls) || pool[0]);
      if (!matched?._directUrl) throw new AppError("No downloadable media found for this Dailymotion video", 400);

      const { downloadDailymotionHls, downloadDailymotionFile } = dailymotionService;
      const { extractSnapchatAudio } = getService('snapchat');

      if (mode === "image") {
        const ext = matched.ext || "jpg";
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
        await downloadDailymotionFile(matched._directUrl, outputPath);
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
      }

      // Progressive MP4 → plain HTTP; HLS → ffmpeg remux
      if (mode !== "audio" && !matched._hls) {
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
        await downloadDailymotionFile(matched._directUrl, outputPath);
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
      }

      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
      try {
        if (matched._hls) {
          await downloadDailymotionHls(matched._directUrl, tmpVideo);
        } else {
          await downloadDailymotionFile(matched._directUrl, tmpVideo);
        }
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        throw err;
      }
      if (mode === "audio") {
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
        try {
          await extractSnapchatAudio(tmpVideo, outputPath);
        } catch (err) {
          try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
          try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
          throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
        }
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "m4a", mimeType: "audio/mp4" }, filePath: outputPath };
      }
      return { stream: fs.createReadStream(tmpVideo), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: tmpVideo };
    }
  }

  // Direct download for Threads
  if (platformKey === "THREADS") {
    const threadsService = getService('threads');
    const snapchatService = getService('snapchat');
    const { getThreadsInfo, downloadThreadsFile } = threadsService;
    const { extractSnapchatAudio } = snapchatService;
    let mediaInfo;
    try {
      mediaInfo = await getThreadsInfo(url);
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(`Failed to fetch Threads post: ${err.message}`, 400);
    }

    if (mode === "image") {
      if (!mediaInfo.images || mediaInfo.images.length === 0) {
        throw new AppError("No image found in this Threads post. It may only contain video.", 400);
      }
      const matchedImage = mediaInfo.images.find((f) => f.quality === quality) || mediaInfo.images[0];
      if (!matchedImage?._directUrl) throw new AppError("Could not find a matching image for this Threads post", 400);
      const ext = matchedImage.ext || "jpg";
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
      await downloadThreadsFile(matchedImage._directUrl, outputPath);
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
    }

    // Audio: pull the muxed MP4 then strip video via ffmpeg
    if (mode === "audio") {
      if (!mediaInfo.formats || mediaInfo.formats.length === 0) {
        throw new AppError("No audio found in this Threads post. It may not contain video.", 400);
      }
      const sourceFormat = mediaInfo.formats[0];
      if (!sourceFormat?._directUrl) throw new AppError("No audio found in this Threads post", 400);
      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.m4a`);
      try {
        await downloadThreadsFile(sourceFormat._directUrl, tmpVideo);
        await extractSnapchatAudio(tmpVideo, outputPath);
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
        throw err instanceof AppError ? err : new AppError(`Failed to extract audio: ${err.message}`, 500);
      }
      try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "m4a", mimeType: "audio/mp4" }, filePath: outputPath };
    }

    if (!mediaInfo.formats || mediaInfo.formats.length === 0) {
      throw new AppError("No video found in this Threads post", 400);
    }
    const q = String(quality || "").toLowerCase();
    const matchedFormat = mediaInfo.formats.find((f) => f.quality.toLowerCase() === q)
      || mediaInfo.formats.find((f) => f.quality.toLowerCase().startsWith(q))
      || mediaInfo.formats[0];
    if (!matchedFormat?._directUrl) throw new AppError("Could not find a matching video format for this Threads post", 400);

    // Normal/Low tiers are transcoded server-side from the single original rendition
    if (matchedFormat._transcodeHeight && !q.includes("original")) {
      const targetH = matchedFormat._transcodeHeight;
      const tmpVideo = path.join(UPLOADS_DIR, `dl_${uid}_tmp.mp4`);
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
      const ffmpegBinPath = ffmpegBin("ffmpeg");
      try {
        await downloadThreadsFile(matchedFormat._directUrl, tmpVideo);
        try {
          await execFileAsync(ffmpegBinPath, ["-y", "-i", tmpVideo, "-vf", `scale=-2:${targetH}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "copy", "-movflags", "+faststart", outputPath], { timeout: 300000 });
        } catch {
          await execFileAsync(ffmpegBinPath, ["-y", "-i", tmpVideo, "-vf", `scale=-2:${targetH}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", outputPath], { timeout: 300000 });
        }
      } catch (err) {
        try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
        try { fs.unlinkSync(outputPath); } catch (err) { logger.warn(`Failed to delete file ${outputPath}: ${err.message}`); }
        throw new AppError(`Failed to transcode video: ${err.message}`, 500);
      }
      try { fs.unlinkSync(tmpVideo); } catch (err) { logger.warn(`Failed to delete file ${tmpVideo}: ${err.message}`); }
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
    }

    const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
    await downloadThreadsFile(matchedFormat._directUrl, outputPath);
    return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
  }

  // Direct download for Pinterest: image via CSRF scraper, video via yt-dlp
  if (platformKey === "PINTEREST") {
    const pinterestService = getService('pinterest');
    // Image download via custom scraper
    if (mode === "image") {
      const { getPinInfo, downloadPinterestFile } = pinterestService;
      const pinInfo = await getPinInfo(url);
      if (pinInfo.images.length === 0) throw new AppError("No image found in this Pinterest pin", 400);
      const matchedFormat = pinInfo.images.find((f) => f.quality === quality) || pinInfo.images[0];
      if (!matchedFormat?._directUrl) throw new AppError("Could not find a matching image for this Pinterest pin", 400);
      const ext = matchedFormat.ext || "jpg";
      const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
      await downloadPinterestFile(matchedFormat._directUrl, outputPath);
      return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
    }
    // Video/audio download via yt-dlp (falls through to default handler below)
  }

  // Direct download for Instagram: try custom scraper first, fall through to yt-dlp on failure
  if (platformKey === "INSTAGRAM") {
    const instagramService = getService('instagram');
    const { getInstagramInfo, downloadInstagramFile } = instagramService;
    try {
      const mediaInfo = await getInstagramInfo(url);

      if (mode === "image") {
        if (!mediaInfo.images || mediaInfo.images.length === 0) throw new AppError("No image", 0);
        const matchedImage = mediaInfo.images.find((f) => f.quality === quality) || mediaInfo.images[0];
        if (!matchedImage?._directUrl) throw new AppError("No matching image", 0);
        const ext = matchedImage.ext || "jpg";
        const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
        await downloadInstagramFile(matchedImage._directUrl, outputPath);
        return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
      }

      if (mediaInfo.formats && mediaInfo.formats.length > 0) {
        let matchedFormat = mediaInfo.formats.find((f) => f.quality === quality);
        if (!matchedFormat && quality) {
          matchedFormat = mediaInfo.formats.find((f) => quality.startsWith(f.quality) || f.quality.startsWith(quality.replace(/\s*\(.*\)/, "")));
        }
        matchedFormat = matchedFormat || mediaInfo.formats[0];
        // Only use the custom scraper for a real progressive URL � DASH fragments are not standalone
        if (matchedFormat?._directUrl && matchedFormat._directUrl.includes(".mp4")) {
          const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.mp4`);
          await downloadInstagramFile(matchedFormat._directUrl, outputPath);
          return { stream: fs.createReadStream(outputPath), title: "download", format: { container: "mp4", mimeType: "video/mp4" }, filePath: outputPath };
        }
      }
    } catch (err) {
      logger.info(`Instagram custom scraper failed for download, falling through to yt-dlp: ${err.message}`);
    }
  }

  // Facebook download: yt-dlp handles Facebook videos/reels (DASH) reliably.
  // The custom scraper (Puppeteer 30s+) is too slow and often yields fragments �
  // it's only useful for photo posts, which the generic image path below handles.

  // Generic image download: fetch _directUrl directly instead of using yt-dlp
  if (mode === "image") {
    // Use cached metadata if available to avoid redundant fetch
    let tempInfo = metadata;
    if (!tempInfo || tempInfo.platformKey !== platformKey) {
      tempInfo = await fetchMetadata(url);
    }
    const matchedImage = tempInfo.images?.find((f) => f.quality === quality) || tempInfo.images?.[0];
    if (!matchedImage?._directUrl) throw new AppError("No matching image found", 400);
    const ext = matchedImage.ext || "jpg";
    const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
    const fileUrl = matchedImage._directUrl;
    try {
      let referer = {};
      try {
        if (new URL(fileUrl).hostname.includes("fbcdn.net")) {
          referer = { Referer: "https://www.facebook.com/" };
        }
      } catch {}
      await ssrfToFile(fileUrl, outputPath, { headers: referer });
    } catch (err) {
      throw err instanceof AppError ? err : new AppError(`Image download failed: ${err.message}`, err.statusCode || 500);
    }
    return { stream: fs.createReadStream(outputPath), title: "download", format: { container: ext, mimeType: `image/${ext}` }, filePath: outputPath };
  }

  const outputPath = path.join(UPLOADS_DIR, `dl_${uid}.%(ext)s`);

  // Parse quality once for reuse
  const qualityHeight = parseInt(String(quality).replace(/\D/g, ""));

  let formatArg;
  let extraArgs = [];

  if (mode === "audio") {
    formatArg = "bestaudio[ext=m4a]/bestaudio/best";
    extraArgs = ["-x", "--audio-format", "m4a"];
  } else if (platformKey === "YOUTUBE") {
    if (qualityHeight) {
      formatArg = `bestvideo[height<=${qualityHeight}]+bestaudio/best[height<=${qualityHeight}]/best`;
    } else {
      formatArg = "bestvideo+bestaudio/best";
    }
    extraArgs = ["--merge-output-format", "mp4"];
  } else {
    if (qualityHeight) {
      formatArg = `best[height<=${qualityHeight}]/bestvideo[height<=${qualityHeight}]+bestaudio/best`;
    } else {
      formatArg = "best";
    }
    extraArgs = ["--merge-output-format", "mp4"];
  }

  const dlArgs = [
    ...withProxy(getCachedDlFlags(url, platformKey)),
    "-f", formatArg,
    ...extraArgs,
    // Vimeo HLS masters can mix protected variants into the ladder � make
    // yt-dlp probe the chosen format and fall back to the next one.
    ...(platformKey === "VIMEO" ? ["--check-formats"] : []),
    "-o", outputPath,
    "--no-playlist",
    "--no-warnings",
    "--no-check-certificates",
    // Abort rather than filling the (ephemeral) disk on multi-hour videos.
    "--max-filesize", "3g",
    "--socket-timeout", "30",
    url,
  ];

  logger.info(`yt-dlp download: ${dlArgs.join(" ")}`);

  try {
    await execFileAsync("yt-dlp", dlArgs, { timeout: 300000 });
  } catch (err) {
    logger.error(`yt-dlp failed: ${err.stderr || err.message}`);

    // Datacenter-IP bot gate — retry with the wide player-client set before
    // falling through to the generic "best" fallback.
    if (platformKey === "YOUTUBE" && isYoutubeBotBlock(err.stderr || err.message)) {
      logger.warn("YouTube bot-check hit during download — retrying with alternate clients");
      try {
        await execFileAsync("yt-dlp", [
          ...dlArgs.slice(0, -1),
          ...YOUTUBE_BOT_RETRY_LADDER[0],
          url,
        ], { timeout: 300000 });
      } catch (botErr) {
        logger.error(`yt-dlp bot-retry failed: ${botErr.stderr || botErr.message}`);
      }
    }

    const fallbackArgs = [
      ...withProxy(getCachedDlFlags(url, platformKey)),
      "-f", "best",
      ...(mode === "audio" ? ["-x", "--audio-format", "m4a"] : ["--merge-output-format", "mp4"]),
      "-o", outputPath,
      "--no-playlist",
      "--no-warnings",
      "--no-check-certificates",
      "--max-filesize", "3g",
      "--socket-timeout", "30",
      url,
    ];

    logger.info(`yt-dlp fallback: ${fallbackArgs.join(" ")}`);

    try {
      await execFileAsync("yt-dlp", fallbackArgs, { timeout: 300000 });
    } catch (err2) {
      const ytDlpFailure = err2.stderr || err2.message;

      // Cobalt rescue: a self-hosted cobalt instance (when configured and
      // opted in via COBALT_PLATFORMS) may succeed where yt-dlp cannot.
      const { cobaltService } = require("./cobalt.service");
      const cobaltEnv = require("../config/env");
      if (cobaltService.isEnabled() && cobaltService.shouldUseCobalt(platformKey) && cobaltEnv.COBALT_FALLBACK_ENABLED) {
        try {
          const tunnel = await cobaltService.getTunnel(url, { mode, quality });
          await assertPublicHttpUrl(tunnel.url);
          // Trust the tunnel URL only when it points at OUR instance —
          // a misconfigured/malicious instance must never become an SSRF bridge.
          const cobaltHost = new URL(cobaltEnv.COBALT_API_URL).hostname;
          if (new URL(tunnel.url).hostname !== cobaltHost) {
            throw new AppError("Cobalt returned an untrusted tunnel URL", 502);
          }
          const ext = tunnel.ext || (mode === "audio" ? "m4a" : "mp4");
          const outPath = path.join(UPLOADS_DIR, `dl_${uid}.${ext}`);
          await ssrfToFile(tunnel.url, outPath, {
            timeout: cobaltEnv.COBALT_TIMEOUT,
            headers: { Accept: "*/*" },
          });
          const mimeType = mode === "audio" ? "audio/mp4" : ext === "mp4" ? "video/mp4" : `video/${ext}`;
          logger.info(`Cobalt rescue succeeded for ${platformKey} (${ext})`);
          return {
            stream: fs.createReadStream(outPath),
            title: "download",
            format: { container: ext, mimeType },
            filePath: outPath,
          };
        } catch (cobaltErr) {
          logger.warn(`Cobalt rescue failed for ${platformKey}: ${cobaltErr.message}`);
        }
      }

      throw new AppError("Download failed: " + ytDlpFailure, 500);
    }
  }

  const downloaded = fs.readdirSync(UPLOADS_DIR).find((f) => f.startsWith(`dl_${uid}`));
  if (!downloaded) {
    throw new AppError("Downloaded file not found", 500);
  }

  const fullPath = path.join(UPLOADS_DIR, downloaded);
  const ext = path.extname(downloaded).replace(".", "") || (mode === "audio" ? "m4a" : "mp4");
  const mimeType = mode === "audio" ? "audio/mp4" : `video/${ext}`;

  return {
    stream: fs.createReadStream(fullPath),
    title: "download",
    format: { container: ext, mimeType },
    filePath: fullPath,
  };
};

// Resolve a streamable direct CDN URL for instant browser download.
// Returns null when the media needs server-side processing (HLS/DASH
// merge, ffmpeg audio extraction) and must go through getStream instead.
const getDirectDownload = async (url, quality, mode = "video") => {
  const platformKey = detectPlatform(url);
  if (!platformKey) {
    throw new AppError(
      "Unsupported platform. Supported: YouTube, Facebook, Twitter/X, Pinterest, Instagram, Reddit, LinkedIn, Threads, ShareChat, TikTok, Vimeo, Dailymotion, Twitch, Bilibili, VK, Rumble, Bluesky",
      400
    );
  }
  if (platformKey === "VIMEO") url = toVimeoPlayerUrl(url);
  if (platformKey === "VK") url = normalizeVkUrl(url);

  // Some CDNs reject requests without a same-origin Referer
  const REFERERS = {
    FACEBOOK: "https://www.facebook.com/",
    INSTAGRAM: "https://www.instagram.com/",
    THREADS: "https://www.threads.net/",
    SNAPCHAT: "https://www.snapchat.com/",
    TWITTER: "https://x.com/",
  };

  let item = null;
  let title = "download";
  let pool = [];

  if (platformKey === "YOUTUBE") {
    // yt-dlp analysis formats don't carry _directUrl � read raw format urls.
    // Only progressive (video+audio) streams can be piped directly; DASH
    // video-only would download without sound, so those fall back.
    const raw = await ytDlpGetInfo(url, platformKey);
    title = raw.title || title;
    const fmts = raw.formats || [];
    if (mode === "audio") {
      const a = fmts
        .filter((f) => f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none"))
        .sort((x, y) => (y.abr || 0) - (x.abr || 0))[0];
      if (a) item = { _directUrl: a.url, ext: a.ext || "m4a" };
    } else {
      const p = fmts
        .filter((f) => f.vcodec && f.vcodec !== "none" && f.acodec && f.acodec !== "none")
        .sort((x, y) => (y.height || 0) - (x.height || 0))[0];
      if (p) item = { _directUrl: p.url, ext: p.ext || "mp4" };
    }
  } else {
    const metadata = await fetchMetadata(url);
    title = metadata.title || title;
    pool =
      mode === "image" ? metadata.images || [] :
      mode === "audio" ? metadata.audioFormats || [] :
      metadata.formats || [];
    item = pool.find((f) => f.quality === quality) || pool[0] || null;
  }

  const directUrl = item?._directUrl;
  // Transcode tiers (Threads Normal/Low) need server-side processing - the
  // CDN only hosts the single original rendition. HLS playlists (Rumble etc.)
  // also cannot be piped raw and must go through getStream/ffmpeg.
  if (!directUrl || item._hls || item._transcodeHeight || /\.(m3u8|mpd)(\?|$)|r_file=chunklist/i.test(directUrl)) return null;

  // Signed CDN URLs (TikTok, Snapchat...) occasionally reject a request �
  // hand back alternate streamable URLs so the controller can retry.
  const alternates = [];
  try {
    const u = new URL(directUrl);
    for (const f of pool || []) {
      const alt = f?._directUrl;
      if (!alt || alt === directUrl || f._hls || /\.(m3u8|mpd)(\?|$)|r_file=chunklist/i.test(alt)) continue;
      let same;
      try { same = new URL(alt).host === u.host; } catch { same = false; }
      if (same) alternates.push(alt);
    }
  } catch {}

  const ext = (
    item.ext ||
    (directUrl.match(/\.([a-z0-9]{2,5})(?:\?|$)/i) || [])[1] ||
    (mode === "audio" ? "m4a" : mode === "image" ? "jpg" : "mp4")
  ).toLowerCase();
  const mimeType =
    mode === "image" ? `image/${ext === "jpg" ? "jpeg" : ext}` :
    mode === "audio" ? `audio/${ext === "mp3" ? "mpeg" : "mp4"}` :
    "video/mp4";

  return { url: directUrl, alternates, referer: REFERERS[platformKey] || null, title, ext, mimeType, platformKey };
};

// Public entry point: enforces the global size + duration caps on whatever
// media file the platform-specific paths produced.
const getStream = async (url, quality, mode, extra) => {
  const result = await getStreamInternal(url, quality, mode, extra);
  if (result.filePath) {
    let stat = null;
    try { stat = fs.statSync(result.filePath); } catch (err) { logger.warn(`Failed to stat file ${result.filePath}: ${err.message}`); }
    if (stat && stat.size > limits.maxDownloadBytes) {
      try { fs.unlinkSync(result.filePath); } catch (err) { logger.warn(`Failed to delete file ${result.filePath}: ${err.message}`); }
      throw new AppError("Media exceeds the maximum allowed download size", 413);
    }
    if (mode !== "image") {
      await assertMediaDurationWithinLimit(result.filePath);
    }
  }
  return result;
};

module.exports = { analyzeUrl, getStream, getDirectDownload };