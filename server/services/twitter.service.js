const https = require("https");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

function fetchUrl(url, opts = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === "https:" ? https : require("http");
    mod.get({
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: opts.accept || "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        ...opts.headers,
      },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const loc = res.headers.location.startsWith("http")
          ? res.headers.location
          : new URL(res.headers.location, url).href;
        return resolve(fetchUrl(loc, opts));
      }
      let d = "";
      res.on("data", (c) => (d += c));
      res.on("end", () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    }).on("error", reject);
  });
}

function parseTweetUrl(url) {
  const match = url.match(/(?:twitter\.com|x\.com)\/(\w+)\/status\/(\d+)/i);
  if (!match) return null;
  return { username: match[1], tweetId: match[2] };
}

function formatDuration(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s)}`;
}

function extractResolution(url) {
  const match = url.match(/(\d+)x(\d+)/);
  if (match) return { width: parseInt(match[1]), height: parseInt(match[2]) };
  return null;
}

function cleanUrl(s) {
  return s.replace(/\\u002F/g, "/").replace(/\\/g, "");
}

function extractImageBase(url) {
  // Extract the base image name from various pbs.twimg.com URL formats
  // Handles: "CfwfpnJWwAEXwe3.jpg", "CfwfpnJWwAEXwe3.jpg:large", "CfwfpnJWwAEXwe3?format=webp&name=small"
  const match = url.match(/\/media\/([^?'"&\\]+)/);
  if (!match) return null;
  let raw = match[1];
  // Strip extension and size suffixes: .jpg, .png, .jpg:large, .jpg:small etc
  raw = raw.replace(/\.(jpg|png|jpeg|webp)(:.+)?$/i, "");
  return raw;
}

async function getMetadataFromFxTwitter(tweetId) {
  try {
    const url = `https://api.fxtwitter.com/status/${tweetId}`;
    const r = await fetchUrl(url, { accept: "application/json" });
    if (r.status !== 200) return null;
    const data = JSON.parse(r.body);
    const tweet = data.tweet;
    if (!tweet) return null;

    const photos = (tweet.media?.photos || []).map((p) => ({
      url: p.url,
      width: p.width,
      height: p.height,
    }));

    const videos = (tweet.media?.videos || []).map((v) => ({
      url: v.url,
      width: v.width,
      height: v.height,
      duration: v.duration,
      thumbnail: v.thumbnail_url,
    }));

    return {
      title: tweet.text || null,
      author: tweet.author?.name || tweet.author?.screen_name || null,
      thumbnail: videos[0]?.thumbnail || photos[0]?.url || null,
      duration: videos[0]?.duration || null,
      photos,
      videos,
    };
  } catch (e) {
    logger.warn(`FxTwitter metadata failed for ${tweetId}: ${e.message}`);
    return null;
  }
}

async function getMetadataFromSyndication(tweetId) {
  try {
    const url = `https://cdn.syndication.twimg.com/tweet-result?id=${tweetId}&token=!`;
    const r = await fetchUrl(url, { accept: "application/json" });
    if (r.status !== 200) return null;
    const data = JSON.parse(r.body);
    if (!data) return null;

    const photos = (data.photos || []).map((p) => ({
      url: p.url,
      width: p.width,
      height: p.height,
    }));

    const videoUrl = data.video?.url || data.mediaDetails?.find(m => m.type === "video")?.url || null;
    const videoThumb = data.mediaDetails?.find(m => m.type === "video")?.url || null;
    const videos = videoUrl ? [{ url: videoUrl, width: null, height: null, duration: null, thumbnail: videoThumb }] : [];

    return {
      title: data.text || null,
      author: data.user?.name || data.user?.screen_name || null,
      thumbnail: videos[0]?.thumbnail || photos[0]?.url || null,
      duration: null,
      photos,
      videos,
    };
  } catch (e) {
    logger.warn(`Syndication metadata failed for ${tweetId}: ${e.message}`);
    return null;
  }
}

async function scrapeTweetPage(username, tweetId) {
  const url = `https://x.com/${username}/status/${tweetId}`;
  const r = await fetchUrl(url);
  if (r.status !== 200) {
    throw new AppError(`Failed to fetch tweet (HTTP ${r.status}). The tweet may be deleted or private.`, 400);
  }

  const html = r.body;
  const videoFormats = [];
  const images = [];
  const seenUrls = new Set();
  const seenImageBases = new Set();

  // --- VIDEOS ---
  const mp4Regex = /https?:\\?\/\\?\/video\.twimg\.com(?:\/ext_tw_video|\/amplify_video|\/tweet_video)\/\d+\/(?:pu\/)?vid\/(?:avc1\/)?(\d+x\d+)\/[^"'\s<>\\]+\.mp4/g;
  let match;
  while ((match = mp4Regex.exec(html)) !== null) {
    const videoUrl = cleanUrl(match[0]);
    if (seenUrls.has(videoUrl)) continue;
    seenUrls.add(videoUrl);
    const res = extractResolution(videoUrl);
    if (res) {
      videoFormats.push({
        quality: `${res.height}p`,
        label: `${res.height}p`,
        url: videoUrl,
        width: res.width,
        height: res.height,
        ext: "mp4",
        type: "video+audio",
      });
    }
  }

  const mp4GenericRegex = /https?:\\?\/\\?\/video\.twimg\.com(?:\/ext_tw_video|\/amplify_video|\/tweet_video)\/\d+\/(?:pu\/)?vid\/[^"'\s<>\\]*\.mp4/g;
  while ((match = mp4GenericRegex.exec(html)) !== null) {
    const videoUrl = cleanUrl(match[0]);
    if (seenUrls.has(videoUrl)) continue;
    seenUrls.add(videoUrl);
    if (!extractResolution(videoUrl)) {
      videoFormats.push({
        quality: "default",
        label: "Default quality",
        url: videoUrl,
        width: null,
        height: null,
        ext: "mp4",
        type: "video+audio",
      });
    }
  }

  videoFormats.sort((a, b) => (b.height || 0) - (a.height || 0));

  // --- IMAGES (capture all pbs.twimg.com/media URLs) ---
  const imageRegex = /https?:\\?\/\\?\/pbs\.twimg\.com\/media\/[^"'\s<>\\]+/g;
  while ((match = imageRegex.exec(html)) !== null) {
    const imgUrl = cleanUrl(match[0]).replace(/&amp;/g, "&");
    const base = extractImageBase(imgUrl);
    if (!base || seenImageBases.has(base)) continue;
    seenImageBases.add(base);

    images.push({
      base,
      thumbnail: `https://pbs.twimg.com/media/${base}.jpg?format=jpg&name=medium`,
      original: `https://pbs.twimg.com/media/${base}.jpg?name=orig`,
      large: `https://pbs.twimg.com/media/${base}.jpg?name=large`,
    });
  }

  // --- THUMBNAILS (og media_images + video poster frames) ---
  const thumbRegex = /https?:\\?\/\\?\/pbs\.twimg\.com\/(?:media_images|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb|ext_tw_dm_video_thumb)\/[^"'\s<>\\]+/g;
  const posterThumbs = [];
  const seenThumbs = new Set();
  while ((match = thumbRegex.exec(html)) !== null) {
    let t = cleanUrl(match[0]).replace(/&amp;/g, "&");
    t = t.replace(/\.(jpg|png|webp)(:.+)?(\?.*)?$/i, ".jpg");
    if (!/\.(jpg|png)$/i.test(t) || seenThumbs.has(t)) continue;
    seenThumbs.add(t);
    posterThumbs.push(t);
  }

  // Extract tweet text
  const ogTitleMatch = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"]+)"/);
  const ogDescMatch = html.match(/<meta[^>]+name="description"[^>]+content="([^"]+)"/);
  const title = ogTitleMatch?.[1] || ogDescMatch?.[1] || null;

  // Extract author
  const authorMatch = html.match(/"name"\s*:\s*"([^"]+)"/);
  const author = authorMatch?.[1] || username;

  if (html.includes("This post is from a protected account") || html.includes("Posts are protected")) {
    throw new AppError("This Twitter account is protected. Only approved followers can view it.", 400);
  }
  if (html.includes("This post doesn") || html.includes("page doesn")) {
    throw new AppError("This tweet appears to be deleted or unavailable.", 400);
  }

  return { videoFormats, images, posterThumbs, thumbnail: posterThumbs[0] || null, title, author };
}

async function getTwitterInfo(url) {
  const parsed = parseTweetUrl(url);
  if (!parsed) {
    throw new AppError("Invalid Twitter/X URL", 400);
  }

  const { username, tweetId } = parsed;

  // Get metadata: try FxTwitter first, then syndication API as fallback
  let metadata = await getMetadataFromFxTwitter(tweetId);
  if (!metadata) {
    metadata = await getMetadataFromSyndication(tweetId);
  }

  // Scrape X page for all video quality variants + image URLs.
  // Anonymous x.com fetches are often blocked (HTTP 404/307 to login); when
  // that happens fall back to the metadata APIs instead of failing outright.
  let scraped = null;
  try {
    scraped = await scrapeTweetPage(username, tweetId);
  } catch (e) {
    logger.warn(`Tweet page scrape failed for ${tweetId}: ${e.message}; using metadata fallback`);
  }

  const hasScrapedMedia = !!(scraped && (scraped.videoFormats.length > 0 || scraped.images.length > 0));
  const hasMetadataMedia = !!(metadata && ((metadata.videos || []).length > 0 || (metadata.photos || []).length > 0));
  if (!hasScrapedMedia && !hasMetadataMedia) {
    throw new AppError("No media found in this tweet. It may be deleted, private, or contain no native media.", 400);
  }

  const title = metadata?.title || scraped?.title || `Tweet by @${username}`;
  const author = metadata?.author || scraped?.author || username;
  const thumbnail = metadata?.thumbnail || scraped?.thumbnail || scraped?.posterThumbs?.[0] || null;
  const duration = metadata?.duration || null;

  // Build video formats (scraped has more quality variants)
  const videoFormats = (scraped?.videoFormats || []).map((f) => ({
    itag: f.quality,
    quality: f.quality,
    label: f.label,
    ext: f.ext,
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: "h264",
    acodec: "aac",
    abr: null,
    audio_channels: 2,
    type: f.type,
    mediaType: "video",
    _directUrl: f.url,
  }));

  // When the page scrape was blocked, synthesize formats from the
  // FxTwitter/syndication metadata (single direct mp4 per video).
  if (videoFormats.length === 0 && metadata?.videos?.length) {
    for (const v of metadata.videos) {
      const h = v.height || null;
      videoFormats.push({
        itag: h ? `${h}p` : "default",
        quality: h ? `${h}p` : "default",
        label: h ? `${h}p` : "Default quality",
        ext: "mp4",
        size: null,
        contentLength: 0,
        fps: null,
        vcodec: "h264",
        acodec: "aac",
        abr: null,
        audio_channels: 2,
        type: "video+audio",
        mediaType: "video",
        _directUrl: v.url,
      });
    }
  }

  // Build image formats
  // Priority: scraped images (deduplicated by base) > FxTwitter photos > syndication photos
  const imageFormats = [];
  const imgSeenBases = new Set();

  for (let i = 0; i < (scraped?.images || []).length; i++) {
    const img = scraped.images[i];
    if (imgSeenBases.has(img.base)) continue;
    imgSeenBases.add(img.base);
    imageFormats.push({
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
      thumbnail: img.thumbnail,
      _directUrl: img.original,
      _largeUrl: img.large,
      width: null,
      height: null,
    });
  }

  // Fallback to FxTwitter/syndication photos if scraping found nothing
  if (imageFormats.length === 0 && metadata?.photos?.length) {
    for (let i = 0; i < metadata.photos.length; i++) {
      const p = metadata.photos[i];
      const base = extractImageBase(p.url) || `unknown_${i}`;
      if (imgSeenBases.has(base)) continue;
      imgSeenBases.add(base);
      imageFormats.push({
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
        thumbnail: p.url,
        _directUrl: p.url?.includes("name=orig") ? p.url : `https://pbs.twimg.com/media/${base}.jpg?name=orig`,
        _largeUrl: `https://pbs.twimg.com/media/${base}.jpg?name=large`,
        width: p.width || null,
        height: p.height || null,
      });
    }
  }

  // Video tweets always expose their poster frame as a downloadable thumbnail
  if (thumbnail && videoFormats.length > 0) {
    imageFormats.push({
      itag: "thumb_0",
      quality: "Thumbnail",
      label: "Tweet Thumbnail",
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

  const audioFormats = videoFormats.length > 0 ? [{
    itag: "aud_0",
    quality: "128kbps",
    label: "M4A Audio (128kbps)",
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
    title,
    thumbnail,
    duration: formatDuration(duration),
    author,
    platform: "Twitter/X",
    platformKey: "TWITTER",
    url,
    formats: videoFormats,
    videoFormats,
    audioFormats,
    images: imageFormats,
  };
}

async function downloadTwitterFile(fileUrl, outputPath) {
  const fs = require("fs");
  return new Promise((resolve, reject) => {
    const u = new URL(fileUrl);
    const mod = u.protocol === "https:" ? https : require("http");
    const file = fs.createWriteStream(outputPath);

    mod.get({
      hostname: u.hostname,
      path: u.pathname + u.search,
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Referer: "https://x.com/",
      },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const loc = res.headers.location.startsWith("http")
          ? res.headers.location
          : new URL(res.headers.location, fileUrl).href;
        return downloadTwitterFile(loc, outputPath).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        file.close();
        try { fs.unlinkSync(outputPath); } catch {}
        return reject(new AppError(`Failed to download (HTTP ${res.statusCode})`, 500));
      }
      res.on("data", (chunk) => file.write(chunk));
      res.on("end", () => { file.end(); resolve(); });
      res.on("error", (err) => {
        file.close();
        try { fs.unlinkSync(outputPath); } catch {}
        reject(err);
      });
    }).on("error", (err) => {
      file.close();
      try { fs.unlinkSync(outputPath); } catch {}
      reject(err);
    });
  });
}

module.exports = { getTwitterInfo, downloadTwitterFile };
