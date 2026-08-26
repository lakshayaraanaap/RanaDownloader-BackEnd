const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const { ssrfText, ssrfHead } = require("../utils/safeHttp");

// Pre-compile regex patterns for better performance
const decodeHtmlEntitiesRegex = {
  amp: /&/g,
  quot: /"/g,
  apos: /&#039;/g,
  lt: /</g,
  gt: />/g,
  xapos: /'/g,
  xfsl: /&#x2F;/g,
  apos2: /'/g
};

function decodeHtmlEntities(str) {
  if (!str) return str;
  return str
    .replace(decodeHtmlEntitiesRegex.amp, "&")
    .replace(decodeHtmlEntitiesRegex.quot, '"')
    .replace(decodeHtmlEntitiesRegex.apos, "'")
    .replace(decodeHtmlEntitiesRegex.lt, "<")
    .replace(decodeHtmlEntitiesRegex.gt, ">")
    .replace(decodeHtmlEntitiesRegex.xapos, "'")
    .replace(decodeHtmlEntitiesRegex.xfsl, "/")
    .replace(decodeHtmlEntitiesRegex.apos2, "'");
}

function cleanUrl(url) {
  if (!url) return url;
  // Pre-compile the regex patterns used in cleanUrl
  const cleanUrlRegex = {
    backslashSlash: /\\\//g,
    unicodeAmp: /\\u0026/g,
    backslash: /\\/g
  };
  return decodeHtmlEntities(url)
    .replace(cleanUrlRegex.backslashSlash, "/")
    .replace(cleanUrlRegex.unicodeAmp, "&")
    .replace(cleanUrlRegex.backslash, "");
}

// Pre-compile regex patterns for extractMetaContent
function createMetaContentPatterns(property) {
  return [
    new RegExp(`<meta[^>]+property=["']${property}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${property}["']`, "i"),
    new RegExp(`<meta[^>]+name=["']${property}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${property}["']`, "i"),
  ];
}

// Cache for meta content patterns to avoid recreating them for the same property
const metaContentPatternCache = new Map();

function extractMetaContent(html, property) {
  // Get or create patterns for this property
  if (!metaContentPatternCache.has(property)) {
    metaContentPatternCache.set(property, createMetaContentPatterns(property));
  }
  const patterns = metaContentPatternCache.get(property);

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
async function probeFileSize(url) {
  try {
    const probe = await ssrfHead(url, { timeout: 5000 });
    return probe.contentLength || 0;
  } catch {
    return 0;
  }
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
  const tryUrls = [
    `https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}`,
    `https://www.facebook.com/plugins/post.php?href=${encodeURIComponent(url)}`,
    url.replace(/\/\/(www\.)?facebook\.com/, "//m.facebook.com"),
    url,
  ];

  for (const tryUrl of tryUrls) {
    try {
      const result = await ssrfText(tryUrl, {
        timeout: 10000,
        maxBytes: 8 * 1024 * 1024,
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "identity",
        },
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
      "No downloadable media found in this Facebook post. The content may be private, deleted, or require a Facebook login.",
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
      ext: "mp4",
      size: sz,
      contentLength: v.size || 0,
      fps: null,
      vcodec: "h264",
      acodec: "aac",
      abr: null,
      audio_channels: 2,
      type: "video+audio",
      mediaType: "video",
      _directUrl: v.url,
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