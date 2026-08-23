const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// TikTok blocks this network entirely (ISP-level), so metadata is fetched via
// the public tikwm.com API which also resolves region-locked CDN links.
// It returns direct, unwatermarked MP4s that are openly fetchable.
// tikwm.com's free tier allows only 1 request/second and answers with
// code -1 / "Free Api Limit" — wait briefly and retry instead of failing.
const RATE_LIMIT_RE = /free api limit|rate limit|1 request\/second/i;

async function apiGet(url) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, attempt * 1500));
    }
    const res = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: AbortSignal.timeout(25000),
    });
    if (!res.ok) {
      throw new AppError(`TikTok service returned HTTP ${res.status}`, 502);
    }
    const j = await res.json();
    if (j.code === 0 && j.data) {
      return j.data;
    }
    lastError = new AppError(
      `Failed to fetch TikTok media (${j.msg || "unknown error"}). The video may be private, deleted, or region-locked.`,
      RATE_LIMIT_RE.test(j.msg || "") ? 429 : 400
    );
    if (!RATE_LIMIT_RE.test(j.msg || "")) {
      throw lastError;
    }
    logger.info(`TikTok API rate-limited, retrying (attempt ${attempt + 1}/3)`);
  }
  throw lastError;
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
  const data = await apiGet(url);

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
      type: "audio",
      mediaType: "audio",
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
