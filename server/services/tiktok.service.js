const { execFile } = require("child_process");
const { promisify } = require("util");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const { ssrfBuffer } = require("../utils/safeHttp");
const LRUCache = require("lru-cache").LRUCache;

const execFileAsync = promisify(execFile);

// Pre-compile regex patterns for better performance
const RATE_LIMIT_RE = /free api limit|rate limit|1 request\/second/i;
const HLS_REGEX = /m3u8/i;

// Cache for tikwm.com API responses (LRU cache with 100 entries, TTL of 1 minute)
const tikwmApiCache = new LRUCache({
  max: 100,
  ttl: 60 * 1000 // 1 minute
});

async function apiGet(url) {
  // Create cache key from the TikTok URL
  const cacheKey = url;
  const cached = tikwmApiCache.get(cacheKey);
  if (cached !== undefined) {
    if (cached instanceof Error) {
      throw cached;
    }
    return cached;
  }

  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
    }
    let j;
    try {
      const res = await ssrfBuffer(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`, {
        timeout: 25000,
        headers: { Accept: "application/json" },
      });
      if (res.status < 200 || res.status >= 300) {
        // 403/5xx usually means the datacenter IP got blocked — retry briefly,
        // then fall back to yt-dlp instead of giving up.
        lastError = new AppError(`TikTok service returned HTTP ${res.status}`, res.status >= 500 ? 502 : 503);
        logger.warn(`TikTok: tikwm HTTP ${res.status}, attempt ${attempt + 1}/3`);
        continue;
      }
      j = JSON.parse(res.body.toString("utf8"));
    } catch (e) {
      lastError = new AppError("TikTok helper service is unreachable from this server.", 502);
      logger.warn(`TikTok: tikwm fetch failed (${e.message}), attempt ${attempt + 1}/3`);
      continue;
    }
    if (j.code === 0 && j.data) {
      // Cache successful result
      tikwmApiCache.set(cacheKey, j.data);
      return j.data;
    }
    lastError = new AppError(
      `Failed to fetch TikTok media (${j.msg || "unknown error"}). The video may be private, deleted, or region-locked.`,
      RATE_LIMIT_RE.test(j.msg || "") ? 429 : 400
    );
    if (!RATE_LIMIT_RE.test(j.msg || "")) {
      // Cache non-rate-limit errors (to avoid repeated failed requests for the same reason)
      tikwmApiCache.set(cacheKey, lastError);
      throw lastError;
    }
    logger.info(`TikTok API rate-limited, retrying (attempt ${attempt + 1}/3)`);
  }
  // Cache the last error (rate limit after retries)
  tikwmApiCache.set(cacheKey, lastError);
  throw lastError;
}

// Fallback extractor: let yt-dlp resolve the post directly when tikwm.com
// refuses us. Returns the same normalized shape as getTikTokInfo.
async function getTikTokInfoViaYtDlp(url) {
  let info;
  try {
    const { stdout } = await execFileAsync(
      "yt-dlp",
      [...require("../utils/proxyPool").getProxyFlags(), "-J", "--no-warnings", "--skip-download", url],
      { timeout: 60000, maxBuffer: 20 * 1024 * 1024 }
    );
    info = JSON.parse(stdout);
  } catch (e) {
    const stderr = (e.stderr || e.message || "").toLowerCase();
    if (/private|not available|removed|login/i.test(stderr)) {
      throw new AppError("This TikTok video is private, deleted, or requires login.", 400);
    }
    throw new AppError("Could not fetch this TikTok video. It may be deleted or region-locked.", 400);
  }

  const title = (info.title || "TikTok video").trim().slice(0, 200);
  const cover = info.thumbnail || null;
  const author = info.uploader_id || info.uploader || null;

  const formats = [];
  const seenHeights = new Set();
  for (const f of info.formats || []) {
    if (!f.url) continue;
    const isProgressiveMp4 = f.ext === "mp4" && f.vcodec !== "none" && f.acodec !== "none";
    const isHls = HLS_REGEX.test(f.protocol || "");
    if (!isProgressiveMp4 && !isHls) continue;
    const h = f.height || null;
    const key = `${h}|${f.format_id}`;
    if (seenHeights.has(key)) continue;
    seenHeights.add(key);
    formats.push({
      itag: `tt_yt_${formats.length}`,
      quality: h ? `${h}p` : (isHls ? "Best available" : "Original"),
      label: h ? `${h}p` : (isHls ? "Best available (HLS)" : "Original"),
      ext: isHls ? "mp4" : "mp4",
      size: null,
      contentLength: 0,
      fps: f.fps || null,
      vcodec: f.vcodec || null,
      acodec: f.acodec || null,
      abr: f.abr || null,
      audio_channels: null,
      type: "video",
      mediaType: "video",
      thumbnail: cover,
      _directUrl: f.url,
      _largeUrl: f.url,
    });
  }
  formats.sort((a, b) => (parseInt(b.quality) || 0) - (parseInt(a.quality) || 0));

  const audioFormats = [];
  const bestAudio = (info.formats || [])
    .filter((f) => f.url && f.vcodec === "none" && f.acodec !== "none")
    .sort((a, b) => (b.abr || 0) - (a.abr || 0))[0];
  if (bestAudio) {
    audioFormats.push({
      itag: "tt_yt_audio",
      quality: "Audio",
      label: "Audio",
      ext: bestAudio.ext === "m4a" ? "m4a" : (bestAudio.ext || "mp3"),
      size: null,
      contentLength: 0,
      fps: null,
      vcodec: "none",
      acodec: bestAudio.acodec || null,
      abr: bestAudio.abr || null,
      audio_channels: null,
      type: "audio",
      mediaType: "audio",
      thumbnail: cover,
      _directUrl: bestAudio.url,
      _largeUrl: bestAudio.url,
    });
  }

  if (formats.length === 0 && audioFormats.length === 0) {
    throw new AppError("No downloadable media found in this TikTok post.", 400);
  }

  return {
    title,
    thumbnail: cover,
    duration: formatDuration(info.duration),
    author,
    platform: "TikTok",
    platformKey: "TIKTOK",
    url,
    formats,
    audioFormats,
    images: cover ? [buildImageFormat(cover, 0, 1)] : [],
  };
}

function abs(u) {
  if (!u) return null;
  return u.startsWith("http") ? u : `https://www.tikwm.com${u}`;
}

function buildVideoFormat(id, quality, label, url) {
  if (!url) return null;
  return {
    itag: `tt_${id}`,
    quality,
    label,
    ext: "mp4",
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: null,
    acodec: null,
    abr: null,
    audio_channels: null,
    type: "video",
    mediaType: "video",
    _directUrl: url,
    _largeUrl: url,
  };
}

function buildImageFormat(imgUrl, i, total) {
  const label = total > 1 ? `Image ${i + 1}` : "Original";
  return {
    itag: `tt_img_${i}`,
    quality: label,
    label,
    ext: ((imgUrl.match(/\.(jpe?g|png|webp)/i) || [])[1] || "jpg").toLowerCase(),
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: null,
    acodec: null,
    abr: null,
    audio_channels: null,
    type: "image",
    mediaType: "image",
    thumbnail: imgUrl,
    _directUrl: imgUrl,
    _largeUrl: imgUrl,
  };
}

function formatDuration(seconds) {
  if (!seconds || seconds < 1) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function getTikTokInfo(url) {
  let data;
  try {
    data = await apiGet(url);
  } catch (err) {
    // tikwm.com blocked/unreachable/mis-parsing → let yt-dlp settle it
    // authoritatively instead of failing the request outright.
    logger.warn(`TikTok: tikwm unavailable (${err.message}) — falling back to yt-dlp`);
    return getTikTokInfoViaYtDlp(url);
  }

  const title = (data.title || "TikTok video").trim().slice(0, 200);
  const author = data.author?.unique_id || data.author?.nickname || null;
  const cover = abs(data.cover || data.origin_cover);
  const durationSec = parseInt(data.duration) || null;

  // Photo posts: array of full-resolution images
  const photoImages = Array.isArray(data.images) ? data.images.filter(Boolean) : [];

  const formats = [
    buildVideoFormat("hd", "hd", "HD (no watermark)", abs(data.hdplay)),
    buildVideoFormat("nowm", "original", "Original (no watermark)", abs(data.play)),
    buildVideoFormat("wm", "watermarked", "With watermark", abs(data.wmplay)),
  ].filter(Boolean);

  const audioFormats = [];
  if (data.music) {
    audioFormats.push({
      itag: "tt_audio",
      quality: "Audio (MP3)",
      label: "Audio (MP3)",
      ext: "mp3",
      size: null,
      contentLength: 0,
      fps: null,
      vcodec: "none",
      acodec: "mp3",
      abr: null,
      audio_channels: 2,
      thumbnail: cover,
      _directUrl: abs(data.music),
      _largeUrl: abs(data.music),
    });
  }

  const images = photoImages.length > 0
    ? photoImages.map((img, i) => buildImageFormat(img, i, photoImages.length))
    : (cover ? [buildImageFormat(cover, 0, 1)] : []);

  if (formats.length === 0 && images.length === 0 && audioFormats.length === 0) {
    throw new AppError("No downloadable media found in this TikTok post.", 400);
  }

  logger.info(`TikTok parsed: author=${author} videos=${formats.length} images=${images.length} photos=${photoImages.length}`);

  return {
    title,
    thumbnail: cover,
    duration: formatDuration(durationSec),
    author,
    platform: "TikTok",
    platformKey: "TIKTOK",
    url,
    formats,
    audioFormats,
    images,
  };
}

module.exports = { getTikTokInfo };