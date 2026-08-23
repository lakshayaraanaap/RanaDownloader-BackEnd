const https = require("https");
const http = require("http");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function formatDuration(seconds) {
  if (!seconds || seconds < 1) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

// ISO-8601 duration ("PT9S", "PT1M30S") → seconds
function parseIsoDuration(iso) {
  const m = String(iso || "").match(/^PT(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
  if (!m) return null;
  return (parseInt(m[1] || 0) * 60) + Math.round(parseFloat(m[2] || 0));
}

function httpGetText(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    try {
      const parsed = new URL(url);
      const mod = parsed.protocol === "https:" ? https : http;
      const req = mod.get(
        {
          hostname: parsed.hostname,
          path: parsed.pathname + parsed.search,
          headers: {
            "User-Agent": UA,
            Accept: "text/html,application/xhtml+xml",
            "Accept-Language": "en-US,en;q=0.9",
          },
        },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
            res.resume();
            const loc = res.headers.location.startsWith("http")
              ? res.headers.location
              : new URL(res.headers.location, url).href;
            return resolve(httpGetText(loc, redirects + 1));
          }
          if (res.statusCode !== 200) {
            res.resume();
            return reject(new AppError(`ShareChat returned HTTP ${res.statusCode}. The post may have been deleted or is private.`, 400));
          }
          let data = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (data += c));
          res.on("end", () => resolve(data));
          res.on("error", reject);
        }
      );
      req.on("error", reject);
      req.setTimeout(20000, () => {
        req.destroy();
        reject(new AppError("ShareChat request timed out", 504));
      });
    } catch (e) {
      reject(e);
    }
  });
}

function unescapeHtml(s) {
  return String(s || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

function metaContent(html, prop) {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]*content=["']([^"']+)["']`, "i");
  const alt = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name)=["']${prop}["']`, "i");
  const m = html.match(re) || html.match(alt);
  return m ? unescapeHtml(m[1]) : null;
}

// The CDN appends &w=<n> resize params to images — stripping them yields the
// full-resolution original.
function upgradeImageUrl(u) {
  return String(u || "").replace(/([?&])w=\d+&?/, "$1").replace(/[?&]$/, "");
}

async function getShareChatInfo(url) {
  // Post pages are canonical without query params (share links carry trackers)
  let cleanUrl = url;
  try {
    const u = new URL(url);
    cleanUrl = u.origin + u.pathname;
  } catch {}

  const html = await httpGetText(cleanUrl);

  // Structured data: ShareChat embeds schema.org VideoObject/ImageObject JSON-LD
  let videoLd = null;
  let imageLd = null;
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      const j = JSON.parse(m[1]);
      if (j["@type"] === "VideoObject") videoLd = j;
      else if (j["@type"] === "ImageObject") imageLd = j;
    } catch {}
  }

  const title =
    (videoLd?.name || imageLd?.name || metaContent(html, "og:title") || "ShareChat content").trim();
  const author = videoLd?.author?.name || imageLd?.author?.name || null;
  const durationSec = parseIsoDuration(videoLd?.duration);
  const thumbnail = unescapeHtml(
    videoLd?.thumbnailUrl || imageLd?.thumbnailUrl || metaContent(html, "og:image") || ""
  ) || null;

  const buildImage = (imgUrl, i, label) => ({
    itag: `sc_img_${i}`,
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
    width: null,
    height: null,
  });

  // ---- Video post ----
  let videoUrl = unescapeHtml(videoLd?.contentUrl || metaContent(html, "og:video:secure_url") || metaContent(html, "og:video:url") || metaContent(html, "og:video") || "");

  // Fallback: first .mp4 whose CDN file base matches the thumbnail's base
  // (feed/recommendation videos carry different base names).
  if (!videoUrl && thumbnail) {
    const base = (thumbnail.match(/\/([A-Za-z0-9_-]{10,})_new_compressed_thumb/) || [])[1];
    if (base) {
      const all = [...html.matchAll(/https?:\/\/[^"'\\\s]+\.mp4[^"'\\\s]*/g)].map((m) => unescapeHtml(m[0]));
      videoUrl = all.find((u) => u.includes(base)) || "";
    }
  }

  if (videoUrl) {
    const formats = [
      {
        itag: "sc_video_original",
        quality: "original",
        label: "Original",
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
        thumbnail,
        _directUrl: videoUrl,
        _largeUrl: videoUrl,
        width: null,
        height: null,
      },
    ];

    // Videos are muxed (video+audio) — offer audio extraction like Snapchat
    const audioFormats = [
      {
        itag: "sc_audio",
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
        _directUrl: videoUrl,
        _largeUrl: videoUrl,
        width: null,
        height: null,
      },
    ];

    logger.info(`ShareChat video parsed: ${cleanUrl}`);
    return {
      title,
      thumbnail,
      duration: formatDuration(durationSec),
      author,
      platform: "ShareChat",
      platformKey: "SHARECHAT",
      url: cleanUrl,
      formats,
      audioFormats,
      images: thumbnail ? [buildImage(thumbnail, 0, "Thumbnail")] : [],
    };
  }

  // ---- Image post ----
  const seen = new Set();
  const images = [];
  const addImage = (raw, label) => {
    if (!raw) return;
    const clean = upgradeImageUrl(unescapeHtml(raw));
    if (!/^https?:\/\//.test(clean)) return;
    try {
      const key = new URL(clean).pathname;
      if (seen.has(key)) return;
      seen.add(key);
    } catch { return; }
    images.push(buildImage(clean, images.length, label));
  };

  addImage(imageLd?.contentUrl, "Original");
  addImage(metaContent(html, "og:image"), "Original");

  // Multi-image posts embed additional CDN images in the page — collect any
  // that share the primary image's directory (UI assets live elsewhere).
  if (images.length > 0) {
    try {
      const dir = new URL(images[0]._directUrl).pathname.replace(/\/[^/]*$/, "/");
      for (const m of html.matchAll(/https?:\/\/[^"'\\\s]*cdn(?:-img)?\.sharechat\.com\/[^"'\\\s]+\.(?:jpe?g|png|webp)[^"'\\\s]*/g)) {
        const cand = unescapeHtml(m[0]);
        if (new URL(cand).pathname.startsWith(dir)) addImage(cand, `Image ${images.length + 1}`);
      }
    } catch {}
  }

  if (images.length === 0) {
    throw new AppError(
      "No downloadable media found on this ShareChat page. The post may have been deleted, made private, or the link is invalid.",
      400
    );
  }

  logger.info(`ShareChat image parsed: ${cleanUrl} (${images.length} images)`);
  return {
    title,
    thumbnail: images[0].thumbnail,
    duration: null,
    author,
    platform: "ShareChat",
    platformKey: "SHARECHAT",
    url: cleanUrl,
    formats: [],
    audioFormats: [],
    images,
  };
}

module.exports = { getShareChatInfo };
