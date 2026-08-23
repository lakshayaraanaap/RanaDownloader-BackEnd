const https = require("https");
const http = require("http");
const fs = require("fs");
const path = require("path");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function loadCookiesString() {
  try {
    const env = require("../config/env");
    const cookiesFile = env.COOKIES_FILE || path.join(__dirname, "..", "cookies.txt");
    if (!fs.existsSync(cookiesFile)) return "";
    const content = fs.readFileSync(cookiesFile, "utf-8");
    const lines = content.split("\n").filter((l) => l && !l.startsWith("#"));
    const cookies = [];
    for (const line of lines) {
      const parts = line.split("\t");
      if (parts.length >= 7) {
        cookies.push(`${parts[5]}=${parts[6]}`);
      }
    }
    return cookies.join("; ");
  } catch {
    return "";
  }
}

function decodeHtmlEntities(str) {
  if (!str) return str;
  return str.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#039;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/").replace(/&#39;/g, "'");
}

function cleanUrl(url) {
  if (!url) return url;
  return decodeHtmlEntities(url).replace(/\\\//g, "/").replace(/\\u0026/g, "&").replace(/\\/g, "");
}

function extractMetaContent(html, property) {
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${property}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${property}["']`, "i"),
    new RegExp(`<meta[^>]+name=["']${property}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${property}["']`, "i"),
  ];
  for (const regex of patterns) {
    const match = html.match(regex);
    if (match) return cleanUrl(match[1]);
  }
  return null;
}

function extractUrlType(url) {
  if (/\/videos?\//.test(url) || /\/watch/.test(url) || /fb\.watch/.test(url)) return "video";
  if (/\/reel\//.test(url)) return "reel";
  if (/\/photo\.php/.test(url) || /\/photo\//.test(url) || /\/photos\//.test(url)) return "photo";
  if (/\/share\/p\//.test(url) || /\/share\/s\//.test(url)) return "shared";
  return "unknown";
}

// Returns { images: [], videos: [{url, quality, source}] }
function extractAllMedia(html) {
  const images = [];
  const videos = [];
  const seenImages = new Set();
  const seenVideoUrls = new Set();

  function addVideo(vUrl, quality, source) {
    if (!vUrl || !vUrl.includes("http") || seenVideoUrls.has(vUrl)) return;
    seenVideoUrls.add(vUrl);
    videos.push({ url: vUrl, quality, source });
  }

  function addImage(imgUrl) {
    if (!imgUrl || !imgUrl.includes("http") || seenImages.has(imgUrl)) return;
    seenImages.add(imgUrl);
    images.push(imgUrl);
  }

  // Extract quality-labeled videos from Facebook JSON data
  // These are the most reliable quality indicators
  const hdSrcMatches = html.match(/"hd_src"\s*:\s*"([^"]+)"/g);
  if (hdSrcMatches) {
    for (const m of hdSrcMatches) {
      const url = m.match(/"hd_src"\s*:\s*"([^"]+)"/)?.[1];
      if (url) addVideo(cleanUrl(url), "720p", "hd_src");
    }
  }

  const sdSrcMatches = html.match(/"sd_src"\s*:\s*"([^"]+)"/g);
  if (sdSrcMatches) {
    for (const m of sdSrcMatches) {
      const url = m.match(/"sd_src"\s*:\s*"([^"]+)"/)?.[1];
      if (url) addVideo(cleanUrl(url), "480p", "sd_src");
    }
  }

  const playableHdMatches = html.match(/"playable_url_quality_hd"\s*:\s*"([^"]+)"/g);
  if (playableHdMatches) {
    for (const m of playableHdMatches) {
      const url = m.match(/"playable_url_quality_hd"\s*:\s*"([^"]+)"/)?.[1];
      if (url) addVideo(cleanUrl(url), "720p", "playable_url_quality_hd");
    }
  }

  const playableMatches = html.match(/"playable_url"\s*:\s*"([^"]+)"/g);
  if (playableMatches) {
    for (const m of playableMatches) {
      const url = m.match(/"playable_url"\s*:\s*"([^"]+)"/)?.[1];
      if (url) addVideo(cleanUrl(url), "360p", "playable_url");
    }
  }

  const videoUrlMatches = html.match(/"video_url"\s*:\s*"([^"]+)"/g);
  if (videoUrlMatches) {
    for (const m of videoUrlMatches) {
      const url = m.match(/"video_url"\s*:\s*"([^"]+)"/)?.[1];
      if (url) addVideo(cleanUrl(url), "360p", "video_url");
    }
  }

  // og:video meta tags
  for (const prop of ["og:video:secure_url", "og:video", "og:video:url", "twitter:player:stream", "twitter:player"]) {
    const val = extractMetaContent(html, prop);
    if (val && val.includes("http")) {
      addVideo(val, "Default", "og:video");
    }
  }

  // Fallback: CDN .mp4 URLs without quality info
  const cdnUrlRegex = /https?:\/\/(?:scontent|external)[^"'\s<>\\]+\.mp4[^"'\s<>\\]*/g;
  let m;
  while ((m = cdnUrlRegex.exec(html)) !== null) {
    addVideo(cleanUrl(m[0]), "Low", "cdn_fallback");
  }

  const fbcdnVideoRegex = /https?:\/\/[^"'\s<>\\]*?fbcdn\.net[^"'\s<>\\]*\.mp4[^"'\s<>\\]*/g;
  while ((m = fbcdnVideoRegex.exec(html)) !== null) {
    addVideo(cleanUrl(m[0]), "Low", "cdn_fallback");
  }

  // <video> tags
  const videoTagRegex = /<video[^>]+src="([^"]+)"/gi;
  while ((m = videoTagRegex.exec(html)) !== null) {
    const vUrl = cleanUrl(m[1]);
    if (vUrl && !vUrl.startsWith("data:") && vUrl.includes("http")) {
      addVideo(vUrl, "Default", "video_tag");
    }
  }

  // Images
  const ogImage = extractMetaContent(html, "og:image");
  if (ogImage) addImage(ogImage);

  const cdnImgRegex = /https?:\/\/(?:scontent|external)[^"'\s<>\\]+/g;
  while ((m = cdnImgRegex.exec(html)) !== null) {
    const raw = cleanUrl(m[0]);
    if (raw.includes(".jpg") || raw.includes(".png") || raw.includes(".jpeg") || raw.includes("scontent")) {
      addImage(raw);
    }
  }

  const fbcdnImgRegex = /https?:\/\/[^"'\s<>\\]*?fbcdn\.net[^"'\s<>\\]+/g;
  while ((m = fbcdnImgRegex.exec(html)) !== null) {
    const raw = cleanUrl(m[0]);
    if (raw.includes(".jpg") || raw.includes(".png") || raw.includes(".jpeg")) {
      addImage(raw);
    }
  }

  const jsonImagePatterns = [
    /"image"\s*:\s*\[?\{?"src"\s*:\s*"([^"]+)"/g,
    /"display_image".*?"url"\s*:\s*"([^"]+)"/gs,
    /"full_image".*?"uri"\s*:\s*"([^"]+)"/gs,
    /"image_url"\s*:\s*"([^"]+)"/g,
  ];
  for (const regex of jsonImagePatterns) {
    while ((m = regex.exec(html)) !== null) {
      addImage(cleanUrl(m[1]));
    }
  }

  const imgTagRegex = /<img[^>]+src="([^"]+)"/gi;
  while ((m = imgTagRegex.exec(html)) !== null) {
    const imgUrl = cleanUrl(m[1]);
    if (!imgUrl || imgUrl.startsWith("data:") || seenImages.has(imgUrl)) continue;
    if (imgUrl.includes("fbcdn") || imgUrl.includes("scontent")) {
      addImage(imgUrl);
    }
  }

  return { images, videos };
}

// HEAD request to get content-length for quality estimation
function probeFileSize(url) {
  return new Promise((resolve) => {
    try {
      const u = new URL(url);
      const mod = u.protocol === "https:" ? https : http;
      const req = mod.request({
        method: "HEAD",
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers: { "User-Agent": UA },
        timeout: 5000,
      }, (res) => {
        res.resume();
        const cl = parseInt(res.headers["content-length"]) || 0;
        resolve(cl);
      });
      req.on("error", () => resolve(0));
      req.on("timeout", () => { req.destroy(); resolve(0); });
      req.end();
    } catch { resolve(0); }
  });
}

async function scrapeWithPuppeteer(url) {
  const { scrapeUrl } = require("./browser.service");
  logger.info(`Facebook: trying Puppeteer for ${url.substring(0, 80)}...`);

  try {
    const media = await scrapeUrl(url, { timeout: 30000 });
    return media;
  } catch (err) {
    logger.warn(`Facebook Puppeteer failed: ${err.message}`);
    return null;
  }
}

async function scrapeWithHttp(url) {
  const mod = url.startsWith("https") ? https : http;

  const urls = [
    `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}`,
    `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(url)}`,
    url.replace(/\/\/(www\.)?facebook\.com/, "//m.facebook.com"),
    url,
  ];

  const cookieStr = loadCookiesString() || "";

  for (const tryUrl of urls) {
    try {
      const result = await new Promise((resolve, reject) => {
        const u = new URL(tryUrl);
        const req = mod.get({
          hostname: u.hostname,
          path: u.pathname + u.search,
          headers: {
            "User-Agent": UA,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
            "Accept-Encoding": "identity",
            ...(cookieStr ? { Cookie: cookieStr } : {}),
          },
        }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const loc = res.headers.location.startsWith("http")
              ? res.headers.location
              : new URL(res.headers.location, tryUrl).href;
            return resolve(scrapeWithHttp(loc));
          }
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve(Buffer.concat(chunks).toString("utf-8")));
        });
        req.on("error", reject);
        req.setTimeout(10000, () => { req.destroy(); reject(new Error("timeout")); });
      });

      if (result && result.length > 500) {
        const { images, videos } = extractAllMedia(result);
        if (images.length > 0 || videos.length > 0) {
          const ogTitle = extractMetaContent(result, "og:title");
          const ogImage = extractMetaContent(result, "og:image");
          const authorMeta = extractMetaContent(result, "article:author");
          return {
            images,
            videos,
            title: ogTitle || "Facebook Post",
            author: authorMeta || null,
            thumbnail: ogImage || null,
          };
        }
      }
    } catch {}
  }

  return null;
}

async function getFacebookInfo(url) {
  const urlType = extractUrlType(url);
  logger.info(`Facebook: fetching ${urlType} from ${url.substring(0, 80)}...`);

  // Method 1: HTTP scraping (fast â€” embed endpoint + mobile page)
  let result = await scrapeWithHttp(url);

  // Method 2: Puppeteer (slower â€” renders JavaScript, captures network requests)
  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    result = await scrapeWithPuppeteer(url);
  }

  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    throw new AppError(
      "No downloadable media found in this Facebook post.\n\n" +
      "This content may require authentication. To download Facebook content:\n" +
      '1. Install "Get cookies.txt LOCALLY" Chrome extension\n' +
      "2. Log into Facebook in Chrome\n" +
      "3. Visit facebook.com, click the extension icon, export cookies\n" +
      "4. Upload the cookies.txt file via the upload button",
      400
    );
  }

  // Format images
  const imagesFormatted = result.images.map((imgUrl, i) => ({
    itag: `img_${i}`,
    quality: `Image ${i + 1}`,
    label: `Photo ${i + 1}`,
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
    thumbnail: imgUrl,
    _directUrl: imgUrl,
    _largeUrl: imgUrl,
    width: null,
    height: null,
  }));

  // Format videos â€” dedupe by URL, pick best quality label for each unique URL
  const videoUrlMap = new Map();
  const videoList = result.videos || [];

  for (const v of videoList) {
    const vUrl = typeof v === "string" ? v : v.url;
    const vQuality = typeof v === "string" ? "Default" : (v.quality || "Default");
    const vSource = typeof v === "string" ? "unknown" : (v.source || "unknown");

    if (!vUrl) continue;

    const existing = videoUrlMap.get(vUrl);
    if (!existing) {
      videoUrlMap.set(vUrl, { url: vUrl, quality: vQuality, source: vSource });
    } else {
      // Upgrade quality label if we find a better one for the same URL
      const rank = { "720p": 4, "480p": 3, "360p": 2, "Default": 1, "Low": 0 };
      if ((rank[vQuality] || 0) > (rank[existing.quality] || 0)) {
        existing.quality = vQuality;
        existing.source = vSource;
      }
    }
  }

  const uniqueVideos = [...videoUrlMap.values()];

  // Probe file sizes to help distinguish quality when labels are the same
  const probed = await Promise.all(
    uniqueVideos.map(async (v) => {
      const size = await probeFileSize(v.url);
      return { ...v, size };
    })
  );

  // If all videos have the same quality label, use file sizes to assign labels
  const sizeSorted = probed.filter((v) => v.size > 0).sort((a, b) => b.size - a.size);
  if (sizeSorted.length >= 2) {
    const allSameQuality = new Set(sizeSorted.map((v) => v.quality)).size === 1;
    if (allSameQuality || sizeSorted.every((v) => v.quality === "Default" || v.quality === "Low")) {
      if (sizeSorted.length === 1) {
        sizeSorted[0].quality = "720p";
      } else if (sizeSorted.length === 2) {
        sizeSorted[0].quality = "720p";
        sizeSorted[1].quality = "360p";
      } else {
        sizeSorted[0].quality = "720p";
        sizeSorted[1].quality = "480p";
        sizeSorted[2].quality = "360p";
        for (let i = 3; i < sizeSorted.length; i++) {
          sizeSorted[i].quality = "240p";
        }
      }
    }
  }

  const ss = (bytes) => {
    if (!bytes || bytes <= 0) return null;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  const videoFormats = probed.map((v, i) => {
    const sz = ss(v.size);
    const qualityLabel = v.quality || `Video ${i + 1}`;
    const displayLabel = sz ? `${qualityLabel} (${sz})` : qualityLabel;

    return {
      itag: `vid_${i}`,
      quality: qualityLabel,
      label: displayLabel,
      ext: "mp4", size: sz, contentLength: v.size || 0,
      fps: null, vcodec: "h264", acodec: "aac", abr: null, audio_channels: 2,
      type: "video+audio", mediaType: "video", _directUrl: v.url,
    };
  });

  if (result.thumbnail && imagesFormatted.length === 0) {
    imagesFormatted.push({
      itag: "thumb_0",
      quality: "Thumbnail",
      label: "Post Thumbnail",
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
      thumbnail: result.thumbnail,
      _directUrl: result.thumbnail,
      _largeUrl: result.thumbnail,
      width: null,
      height: null,
    });
  }

  const audioFormats = videoFormats.length > 0 ? [{
    itag: "aud_0",
    quality: "128kbps",
    label: "Audio (Embedded)",
    ext: "m4a",
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: "none",
    acodec: "aac",
    abr: 128,
    audio_channels: 2,
    type: "audio",
    mediaType: "audio",
  }] : [];

  return {
    title: decodeHtmlEntities(result.title || "Facebook Post"),
    thumbnail: result.thumbnail || (result.images.length > 0 ? result.images[0] : null),
    duration: null,
    author: result.author || null,
    platform: "Facebook",
    platformKey: "FACEBOOK",
    url,
    formats: videoFormats,
    videoFormats,
    audioFormats,
    images: imagesFormatted,
  };
}

module.exports = { getFacebookInfo, extractUrlType };
