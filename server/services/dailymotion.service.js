const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const { ssrfText } = require("../utils/safeHttp");
const { ffmpegBin } = require("../utils/ffmpegPath");
const LRUCache = require("lru-cache").LRUCache;

const execFileAsync = promisify(execFile);

// Cache for curlText responses (LRU cache with 100 entries, TTL of 5 minutes)
const curlTextCache = new LRUCache({
  max: 100,
  ttl: 5 * 60 * 1000 // 5 minutes
});

// Cache for curlToFile responses (LRU cache with 50 entries, TTL of 1 hour)
const curlToFileCache = new LRUCache({
  max: 50,
  ttl: 60 * 60 * 1000 // 1 hour
});

// Cache for HLS master playlist parsing (LRU cache with 50 entries, TTL of 10 minutes)
const hlsMasterCache = new LRUCache({
  max: 50,
  ttl: 10 * 60 * 1000 // 10 minutes
});

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Dailymotion's CDN edge (Cloudflare) scores non-browser TLS handshakes as
// bots (403 E005) — Node's https stack and ffmpeg are both rejected while
// curl passes. All CDN traffic therefore goes through curl; only the player
// metadata endpoint tolerates plain Node requests.
// Pre-compile regex patterns for better performance
const videoIdRegexPatterns = [
  /dailymotion\.com\/(?:video|embed\/video)\/([a-z0-9]+)/i,
  /dai\.ly\/([a-z0-9]+)/i
];

function extractVideoId(url) {
  if (!url) return null;
  const strUrl = String(url);
  for (const pattern of videoIdRegexPatterns) {
    const match = strUrl.match(pattern);
    if (match) return match[1];
  }
  return null;
}

function formatDuration(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function curlText(url, timeoutMs = 20000) {
  // Create cache key from URL and timeout
  const cacheKey = `${url}:${timeoutMs}`;
  const cached = curlTextCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  const { stdout } = await execFileAsync(
    "curl",
    ["-s", "--fail", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", UA, "-H", "Referer: https://www.dailymotion.com/", url],
    { timeout: timeoutMs + 5000, maxBuffer: 10 * 1024 * 1024 }
  );
  const result = stdout;
  curlTextCache.set(cacheKey, result);
  return result;
}

async function curlToFile(url, outputPath, timeoutMs = 300000) {
  // Create cache key from URL, outputPath, and timeout
  const cacheKey = `${url}:${outputPath}:${timeoutMs}`;
  const cached = curlToFileCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  await execFileAsync(
    "curl",
    ["-s", "--fail", "-L", "--max-time", String(Math.ceil(timeoutMs / 1000)), "-A", UA, "-H", "Referer: https://www.dailymotion.com/", "-o", outputPath, url],
    { timeout: timeoutMs + 5000, maxBuffer: 10 * 1024 * 1024 }
  );
  // Note: We don't cache the result of curlToFile as it writes to a file
  // Instead, we just mark that we've processed this combination
  curlToFileCache.set(cacheKey, true);
}

async function expandHlsMaster(masterUrl) {
  // Check cache first
  const cached = hlsMasterCache.get(masterUrl);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const body = await curlText(masterUrl);
    if (body.includes("#EXT-X-STREAM-INF")) {
      const result = parseMasterPlaylist(masterUrl, body);
      hlsMasterCache.set(masterUrl, result);
      return result;
    }
  } catch (err) {
    logger.info(`Dailymotion: HLS master fetch failed: ${err.message}`);
  }
  const result = [];
  hlsMasterCache.set(masterUrl, result);
  return result;
}

/**
 * Fallback extractor for Dailymotion using the player metadata endpoint
 * (the same API the embedded web player calls). Works on hosts where
 * yt-dlp's page-scraping path is blocked by datacenter-IP walls.
 */
async function getDailymotionInfo(rawUrl) {
  const videoId = extractVideoId(rawUrl);
  if (!videoId) {
    throw new AppError("Invalid Dailymotion URL. Supported: dailymotion.com/video/{id} or dai.ly/{id}", 400);
  }

  logger.info(`Dailymotion: fetching player metadata for ${videoId}`);

  let meta = null;
  try {
    meta = JSON.parse(
      await ssrfText(`https://www.dailymotion.com/player/metadata/video/${videoId}`, {
        timeout: 15000,
        headers: { Accept: "application/json,*/*" },
      })
    );
  } catch {}
  if (!meta) {
    try {
      meta = JSON.parse(await curlText(`https://www.dailymotion.com/player/metadata/video/${videoId}`));
    } catch (err) {
      throw new AppError(`Could not reach Dailymotion for this video (${err.message}).`, 502);
    }
  }

  if (!meta || meta.error) {
    const reason = meta?.error?.title || "video unavailable";
    throw new AppError(`This Dailymotion video is not available: ${reason}.`, 404);
  }

  const title = meta.title || "Dailymotion video";
  const author = meta.owner?.screenname || meta.owner?.username || null;

  const thumbnails = meta.thumbnails && typeof meta.thumbnails === "object"
    ? Object.entries(meta.thumbnails)
        .map(([h, u]) => ({ height: parseInt(h, 10) || 0, url: u }))
        .sort((a, b) => b.height - a.height)
    : [];
  const poster =
    (meta.posters && (meta.posters["1080"] || meta.posters["720"] || meta.posters["480"])) ||
    meta.poster_url ||
    thumbnails[0]?.url ||
    null;

  const images = (poster ? [{ height: Infinity, url: poster }] : [])
    .concat(thumbnails)
    .slice(0, 8)
    .map((t, i) => ({
      itag: `dm_thumb_${i}`,
      quality: i === 0 ? "Thumbnail" : `Thumbnail ${t.height}`,
      label: i === 0 ? "Thumbnail" : `Thumbnail ${t.height}px`,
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
      width: null,
      height: t.height === Infinity ? null : t.height,
    }));

  const formats = [];
  const seen = new Set();
  const pushFormat = (f) => {
    if (!f._directUrl || seen.has(f._directUrl)) return;
    seen.add(f._directUrl);
    formats.push({
      itag: `dm_${formats.length}`,
      quality: f.quality,
      label: f.label,
      ext: "mp4",
      size: null,
      contentLength: 0,
      fps: null,
      vcodec: f._hls ? "h264" : null,
      acodec: f._hls ? "aac" : null,
      abr: null,
      audio_channels: f._hls ? 2 : null,
      type: "video+audio",
      mediaType: "video",
      thumbnail: poster,
      _directUrl: f._directUrl,
      _largeUrl: f._directUrl,
      _hls: Boolean(f._hls),
      width: f.width || null,
      height: f.height || null,
    });
  };

  // Progressive MP4s when the metadata exposes them (per-resolution keys).
  const qualities = meta.qualities && typeof meta.qualities === "object" ? meta.qualities : {};
  const directEntries = [];
  const hlsMasters = [];
  for (const [key, list] of Object.entries(qualities)) {
    for (const q of Array.isArray(list) ? list : []) {
      if (!q?.url) continue;
      if (/mpegurl/i.test(q.type || "")) hlsMasters.push(q.url);
      else if (/mp4/i.test(q.type || "")) {
        const h = /^\d+$/.test(key) ? parseInt(key, 10) : null;
        directEntries.push({ height: h, url: q.url });
      }
    }
  }

  for (const e of directEntries.sort((a, b) => (b.height || 0) - (a.height || 0))) {
    pushFormat({
      quality: e.height ? `${e.height}p` : "Original",
      label: e.height ? `${e.height}p` : "Original",
      height: e.height,
      _directUrl: e.url,
    });
  }

  // Expand each HLS master into per-resolution variants so users keep
  // quality choices even when no progressive MP4s exist.
  for (const master of [...new Set(hlsMasters)].slice(0, 2)) {
    const variants = await expandHlsMaster(master);
    if (variants.length > 0) {
      for (const v of variants.slice(0, 6)) {
        pushFormat({
          quality: v.height ? `${v.height}p` : "Best available",
          label: v.height ? `${v.height}p (HLS)` : "Best available (HLS)",
          height: v.height,
          width: v.width,
          _directUrl: v.url,
          _hls: true,
        });
      }
    } else {
      pushFormat({
        quality: "Best available",
        label: "Best available (HLS)",
        _directUrl: master,
        _hls: true,
      });
    }
  }

  if (formats.length === 0) {
    throw new AppError(
      "No playable streams found for this Dailymotion video. It may be private, geo-blocked, or deleted.",
      400
    );
  }

  const best = formats.find((f) => !f._hls) || formats[0];
  const audioFormats = [{
    itag: "dm_audio",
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
    thumbnail: poster,
    _directUrl: best._directUrl,
    _largeUrl: best._directUrl,
    _hls: Boolean(best._hls),
    width: null,
    height: null,
  }];

  return {
    title,
    thumbnail: poster,
    duration: meta.duration ? formatDuration(meta.duration) : null,
    author,
    platform: "Dailymotion",
    platformKey: "DAILYMOTION",
    url: rawUrl,
    _dmFallback: true,
    formats,
    audioFormats,
    images,
  };
}

/** Download an HLS stream: segments fetched via curl (bypasses the TLS bot
 * wall), merged offline by ffmpeg from a fully-local playlist. */
async function downloadDailymotionHls(hlsUrl, outputPath) {
  const { Semaphore } = require("../utils/concurrency");
  const path = require("path");

  // Resolve master → best variant.
  let targetUrl = hlsUrl;
  let body = await curlText(targetUrl);
  if (body.includes("#EXT-X-STREAM-INF")) {
    const variants = parseMasterPlaylist(targetUrl, body);
    if (variants.length === 0) throw new AppError("Empty Dailymotion HLS manifest", 502);
    targetUrl = variants[0].url;
    body = await curlText(targetUrl);
  }

  // Collect every referenced resource (segments + init map).
  const base = targetUrl.replace(/[^/]*$/, "");
  const lines = String(body).split("\n").map((l) => l.trimEnd());
  const resources = []; // { url, localName }
  const seenRes = new Set();
  const addResource = (u) => {
    if (!u || /^https?:\/\//i.test(u) === false && u.startsWith("/")) return; // root-relative unsupported by DM playlists
    const abs = /^https?:\/\//i.test(u) ? u : base + u;
    if (seenRes.has(abs)) return;
    seenRes.add(abs);
    resources.push({ url: abs, localName: `seg_${String(resources.length).padStart(4, "0")}${path.extname(new URL(abs).pathname) || ".bin"}` });
  };
  for (const line of lines) {
    if (line.startsWith("#EXT-X-MAP:")) {
      addResource(line.match(/URI="([^"]+)"/)?.[1]);
    } else if (line && !line.startsWith("#")) {
      addResource(line);
    }
  }
  if (resources.length === 0) throw new AppError("Empty Dailymotion HLS media playlist", 502);

  // Fetch all segments through curl with bounded concurrency.
  const segDir = `${outputPath}.segdir`;
  fs.mkdirSync(segDir, { recursive: true });
  try {
    const sem = new Semaphore(5);
    await Promise.all(resources.map(async (res) => {
      const release = await sem.acquire();
      try {
        await curlToFile(res.url, path.join(segDir, res.localName));
        res.fetched = true;
      } finally {
        release();
      }
    }));

    // Rewrite the playlist to point at the local copies and merge offline.
    let idx = 0;
    const localNameOf = new Map(resources.map((r) => [r.url, r.localName]));
    const localPlaylist = lines
      .map((line) => {
        if (line.startsWith("#EXT-X-MAP:")) {
          const u = line.match(/URI="([^"]+)"/)?.[1];
          const abs = u && !/^https?:\/\//i.test(u) ? base + u : u;
          return abs ? line.replace(/URI="[^"]+"/, `URI="${localNameOf.get(abs)}"`) : line;
        }
        if (!line.trim() || line.trim().startsWith("#")) return line;
        const abs = /^https?:\/\//i.test(line.trim()) ? line.trim() : base + line.trim();
        idx++;
        void idx;
        return localNameOf.get(abs) || "";
      })
      .join("\n");
    const playlistPath = path.join(segDir, "local.m3u8");
    fs.writeFileSync(playlistPath, localPlaylist);

    const ffmpeg = ffmpegBin("ffmpeg");
    await execFileAsync(
      ffmpeg,
      ["-y", "-hide_banner", "-loglevel", "error", "-i", playlistPath, "-c", "copy", "-bsf:a", "aac_adtstoasc", "-movflags", "+faststart", outputPath],
      { timeout: 600000 }
    );
  } catch (err) {
    try { fs.unlinkSync(outputPath); } catch {}
    throw err instanceof AppError ? err : new AppError(`Failed to download Dailymotion HLS video: ${err.message}`, 500);
  } finally {
    try { fs.rmSync(segDir, { recursive: true, force: true }); } catch {}
  }
}

/** Direct file download (progressive MP4s / thumbnails) via curl. */
async function downloadDailymotionFile(fileUrl, outputPath) {
  try {
    await curlToFile(fileUrl, outputPath);
  } catch (err) {
    try { fs.unlinkSync(outputPath); } catch {}
    throw new AppError(`Failed to download Dailymotion media: ${err.message}`, 500);
  }
}

// Parse an HLS master playlist into [{height, bandwidth, url}] entries,
// resolving relative URIs against the master URL.
function parseMasterPlaylist(manifestUrl, body) {
  const out = [];
  const base = manifestUrl.replace(/[^/]*$/, "");
  const lines = String(body).split("\n").map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith("#EXT-X-STREAM-INF")) continue;
    const attrs = lines[i];
    const res = attrs.match(/RESOLUTION=(\d+)x(\d+)/);
    const bw = parseInt(attrs.match(/[,:]BANDWIDTH=(\d+)/)?.[1] || "0", 10);
    let uri = lines[i + 1];
    if (!uri || uri.startsWith("#")) continue;
    if (!/^https?:\/\//i.test(uri)) uri = base + uri;
    out.push({
      height: res ? parseInt(res[2], 10) : null,
      width: res ? parseInt(res[1], 10) : null,
      bandwidth: bw,
      url: uri,
    });
  }
  return out.sort((a, b) => (b.height || b.bandwidth || 0) - (a.height || a.bandwidth || 0));
}

module.exports = { getDailymotionInfo, extractVideoId, downloadDailymotionHls, downloadDailymotionFile };