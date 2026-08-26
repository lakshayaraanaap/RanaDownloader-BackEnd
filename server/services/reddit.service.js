/* global document, window */
const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const LRUCache = require("lru-cache").LRUCache;

const execFileAsync = promisify(execFile);

// Cache for HTTP GET responses (LRU cache with 100 entries, TTL of 5 minutes)
const httpGetCache = new LRUCache({
  max: 100,
  ttl: 5 * 60 * 1000 // 5 minutes
});

// Cache for resolved URLs (LRU cache with 50 entries, TTL of 10 minutes)
const resolveRedirectsCache = new LRUCache({
  max: 50,
  ttl: 10 * 60 * 1000 // 10 minutes
});

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const { ffmpegBin } = require("../utils/ffmpegPath");
const { assertPublicHttpUrl } = require("../utils/ssrfGuard");
const { ssrfBuffer, ssrfToFile, ssrfResolveUrl, assertHlsManifestSafe } = require("../utils/safeHttp");

// Pre-compile regex patterns for extractPostId
const extractPostIdRegexPatterns = [
  /\/comments\/([a-z0-9]+)/i,
  /\/video\/([a-z0-9]+)/i,
  /\/gallery\/([a-z0-9]+)/i,
  /redd\.it\/([a-z0-9]+)/i
];

function httpGet(url) {
  // Check cache first
  const cached = httpGetCache.get(url);
  if (cached !== undefined) {
    return cached;
  }

  // ssrfBuffer validates the initial URL and every redirect hop.
  const result = ssrfBuffer(url, {
    headers: { "User-Agent": UA, Referer: "https://www.reddit.com/", Accept: "*/*" },
    timeout: 30000,
  });
  httpGetCache.set(url, result);
  return result;
}

function httpGetString(url) {
  // Check cache first
  const cached = httpGetCache.get(`${url}:string`);
  if (cached !== undefined) {
    return cached;
  }

  const result = httpGet(url).then((r) => ({ ...r, body: Buffer.isBuffer(r.body) ? r.body.toString("utf-8") : String(r.body) }));
  httpGetCache.set(`${url}:string`, result);
  return result;
}

// Pre-compile regex patterns for extractPostId
function extractPostId(url) {
  if (!url) return null;
  for (const pattern of extractPostIdRegexPatterns) {
    const m = url.match(pattern);
    if (m) return m[1];
  }
  return null;
}

// Resolve share/short links (reddit.com/r/sub/s/TOKEN, v.redd.it, gallery)
// to the real post URL. ssrfResolveUrl follows every redirect hop through
// the SSRF-guarded client.
async function resolveRedirects(url, maxHops = 5) {
  // Create cache key from URL and maxHops
  const cacheKey = `${url}:${maxHops}`;
  const cached = resolveRedirectsCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }

  try {
    const finalUrl = await ssrfResolveUrl(url, {
      timeout: 10000,
      maxRedirects: maxHops,
      headers: { Accept: "text/html,*/*" },
    });
    const result = finalUrl || url;
    resolveRedirectsCache.set(cacheKey, result);
    return result;
  } catch {
    const result = url;
    resolveRedirectsCache.set(cacheKey, result);
    return result;
  }
}

// Pre-compile regex patterns for decodeHtmlEntities
const decodeHtmlEntitiesRegex = {
  amp: /&/g,
  quot: /"/g,
  apos: /'/g,
  lt: /</g,
  gt: />/g
};

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(decodeHtmlEntitiesRegex.amp, "&")
    .replace(decodeHtmlEntitiesRegex.quot, '"')
    .replace(decodeHtmlEntitiesRegex.apos, "'")
    .replace(decodeHtmlEntitiesRegex.lt, "<")
    .replace(decodeHtmlEntitiesRegex.gt, ">");
}

function parseMpd(mpdXml) {
  const qualities = [];
  const adaptationSets = [...mpdXml.matchAll(/<AdaptationSet\b[^>]*>[\s\S]*?<\/AdaptationSet>/gi)];
  const videoMatches = adaptationSets.filter((match) => /(?:contentType\s*=\s*["']video["']|mimeType\s*=\s*["']video\/)/i.test(match[0]));
  const audioMatches = adaptationSets.filter((match) => /(?:contentType\s*=\s*["']audio["']|mimeType\s*=\s*["']audio\/)/i.test(match[0]));

  if (videoMatches.length > 0) {
    const videoMatch = [videoMatches.map((match) => match[0]).join("")];
    const repRegex = /<Representation[^>]*>[\s\S]*?<\/Representation>/gi;
    let repMatch;
    while ((repMatch = repRegex.exec(videoMatch[0])) !== null) {
      const rep = repMatch[0];
      const baseUrlMatch = rep.match(/<BaseURL>([^<]+)<\/BaseURL>/);
      if (!baseUrlMatch) continue;

      const bandwidth = parseInt(rep.match(/bandwidth="(\d+)"/)?.[1] || "0");
      const height = parseInt(rep.match(/height="(\d+)"/)?.[1] || "0");
      const width = parseInt(rep.match(/width="(\d+)"/)?.[1] || "0");
      const codecs = rep.match(/codecs="([^"]+)"/)?.[1] || "";
      const fpsStr = rep.match(/frameRate="([^"]+)"/)?.[1] || "";
      let fps = null;
      if (fpsStr.includes("/")) {
        const parts = fpsStr.split("/");
        fps = Math.round(parseInt(parts[0]) / parseInt(parts[1]));
      } else {
        fps = parseInt(fpsStr) || null;
      }

      qualities.push({
        baseUrl: baseUrlMatch[1],
        type: "video",
        bandwidth,
        width,
        height,
        codecs,
        fps,
        bitrate: Math.round(bandwidth / 1000),
      });
    }
  }

  if (audioMatches.length > 0) {
    const audioMatch = [audioMatches.map((match) => match[0]).join("")];
    const repRegex = /<Representation[^>]*>[\s\S]*?<\/Representation>/gi;
    let repMatch;
    while ((repMatch = repRegex.exec(audioMatch[0])) !== null) {
      const rep = repMatch[0];
      const baseUrlMatch = rep.match(/<BaseURL>([^<]+)<\/BaseURL>/);
      if (!baseUrlMatch) continue;

      const bandwidth = parseInt(rep.match(/bandwidth="(\d+)"/)?.[1] || "0");
      const codecs = rep.match(/codecs="([^"]+)"/)?.[1] || "";

      qualities.push({
        baseUrl: baseUrlMatch[1],
        type: "audio",
        bandwidth,
        codecs,
        bitrate: Math.round(bandwidth / 1000),
      });
    }
  }

  return qualities;
}

async function getRedditInfo(url) {
  let postId = extractPostId(url);
  if (!postId) {
    // Short/share links don't contain the post ID — follow redirects to find it
    const resolvedUrl = await resolveRedirects(url);
    postId = extractPostId(resolvedUrl);
    if (postId && resolvedUrl !== url) url = resolvedUrl;
  }
  if (!postId) throw new AppError("Could not extract Reddit post ID from URL", 400);

  logger.info(`Reddit: fetching post ${postId}`);

  // Validate the navigation target before launching any browser work.
  await assertPublicHttpUrl(url);
  const { getBrowser } = require("./browser.service");
  const browser = await getBrowser();
  const page = await browser.newPage();

  let dom = null;
  try {
    await page.setViewport({ width: 1280, height: 900 });
    await page.setUserAgent(UA);
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    try { await page.waitForNetworkIdle({ timeout: 6000, idleTime: 1200 }); } catch {}
    await new Promise((r) => setTimeout(r, 2500));

    // Scroll the post so lazily-hydrated web components (gallery slides AND
    // the shreddit player) receive their media data before extraction.
    try {
      await page.evaluate(async () => {
        await new Promise((resolve) => {
          let scrolled = 0;
          const step = () => {
            window.scrollBy(0, 700);
            scrolled += 700;
            if (scrolled >= 4200 || window.scrollY + window.innerHeight >= document.documentElement.scrollHeight) return resolve();
            setTimeout(step, 180);
          };
          step();
        });
        window.scrollTo(0, 0);
      });
      await new Promise((r) => setTimeout(r, 600));
    } catch {}

    dom = await page.evaluate(() => {
      const out = { post: {}, player: {}, images: [], title: "", author: "", duration: null, ogImage: null };
      const post = document.querySelector("shreddit-post");
      if (post) {
        for (const a of post.attributes) out.post[a.name] = a.value;
        out.title = post.getAttribute("post-title") || "";
        out.author = post.getAttribute("author") || "";
      }
      const player = document.querySelector("shreddit-player, shreddit-video-player");
      if (player) {
        for (const a of player.attributes) out.player[a.name] = a.value;
        try {
          const pkg = JSON.parse(player.getAttribute("packaged-media-json") || "{}");
          if (pkg && pkg.playbackMp4s && typeof pkg.playbackMp4s.duration === "number") {
            out.duration = pkg.playbackMp4s.duration;
          }
        } catch {}
      }
      const ogTitle = document.querySelector('meta[property="og:title"]');
      if (ogTitle && !out.title) out.title = ogTitle.getAttribute("content") || "";
      const ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage) out.ogImage = ogImage.getAttribute("content") || "";
      const seen = new Set();
      const pushImg = (s) => {
        if (!s || !/^https?:\/\//.test(s)) return;
        // Post images live on i.redd.it (direct) or preview/external-preview.redd.it
        // (rendered renditions). Galleries use preview URLs — accept all three.
        if (!/^https?:\/\/(i|preview|external-preview)\.redd\.it\//.test(s)) return;
        if (seen.has(s)) return;
        seen.add(s);
        out.images.push(s);
      };
      // Actual post media first (media grid / gallery / lightbox containers)
      document.querySelectorAll(
        'shreddit-post [slot="post-media-grid"] img, shreddit-post gallery-carousel img, ' +
        "shreddit-post shreddit-media-lightbox img, shreddit-post gallery-carousel faceplate-img, " +
        "shreddit-post [slot=\"post-media-grid\"] faceplate-img"
      ).forEach((el) => {
        pushImg(el.currentSrc || el.src || el.getAttribute("src") || el.getAttribute("srcset")?.split(" ")[0] || "");
      });
      // Then any other redd.it image inside the post (single-image posts)
      document.querySelectorAll("shreddit-post img").forEach((img) => {
        pushImg(img.currentSrc || img.src || img.getAttribute("data-src") || "");
      });
      // Fallback: whole page (old Reddit layouts / embedded markup)
      if (out.images.length === 0) {
        document.querySelectorAll("img").forEach((img) => {
          pushImg(img.currentSrc || img.src || img.getAttribute("data-src") || "");
        });
      }
      return out;
    });

    // Galleries: the carousel only renders the few slides near the viewport,
    // so DOM scraping misses most images. The post's .json endpoint (fetched
    // same-origin inside the page so it passes Reddit's network security)
    // lists EVERY slide in order via gallery_data.items + media_metadata.
    try {
      dom.galleryJsonImages = await page.evaluate(async (pid) => {
        try {
          const res = await fetch(`https://www.reddit.com/comments/${pid}.json?raw_json=1&limit=1`, { headers: { Accept: "application/json" } });
          if (!res.ok) return [];
          const json = await res.json();
          const data = json?.[0]?.data?.children?.[0]?.data;
          if (!data || !data.is_gallery || !data.media_metadata) return [];
          const ids = (data.gallery_data?.items || []).map((i) => i.media_id).filter(Boolean);
          const ordered = ids.length > 0 ? ids : Object.keys(data.media_metadata);
          const urls = [];
          for (const id of ordered) {
            const meta = data.media_metadata[id];
            if (!meta || meta.status !== "valid") continue;
            const raw = meta.s?.u || meta.s?.gif || null;
            if (raw) urls.push(String(raw).replace(/&/g, "&"));
          }
          return urls;
        } catch { return []; }
      }, postId);
    } catch { dom.galleryJsonImages = []; }
  } finally {
    await page.close();
  }

  if (!dom || (!dom.post["post-type"] && !dom.player.src)) {
    throw new AppError("Could not load this Reddit post. It may be deleted or private.", 400);
  }

  const postType = dom.post["post-type"] || "";
  const contentHref = dom.post["content-href"] || null;
  const domain = dom.post.domain || "";
  const title = decodeHtmlEntities(dom.title || postId);
  const author = dom.author || null;
  const thumbnail = dom.player.poster || dom.ogImage || null;

  const isVideo = postType === "video" || (contentHref && /v\.redd\.it/.test(contentHref)) || Boolean(dom.player.src);

  // preview.redd.it serves downscaled renditions of assets hosted on i.redd.it.
  // Gallery asset paths look like "/<post-slug>-v0-<mediaId>.jpg" — ONLY the
  // trailing mediaId resolves on i.redd.it (the slug form returns 403).
  // external-preview.redd.it proxies third-party images with a per-param
  // signature (s=) — those must be kept exactly as-is.
  const toFullRes = (u) => {
    try {
      const parsed = new URL(u);
      if (parsed.hostname === "preview.redd.it") {
        const m = parsed.pathname.match(/\/([A-Za-z0-9_-]+)\.([A-Za-z0-9]{2,5})$/);
        if (!m) return u;
        const idMatch = m[1].match(/-v0-([A-Za-z0-9]+)$/);
        const id = idMatch ? idMatch[1] : m[1];
        return `https://i.redd.it/${id}.${m[2]}`;
      }
      if (parsed.hostname === "i.redd.it") return "https://i.redd.it" + parsed.pathname;
      return u;
    } catch { return u; }
  };
  const seenPaths = new Set();
  const finalImageUrls = [];
  const addImage = (raw) => {
    if (!raw) return;
    const full = toFullRes(raw);
    let p;
    try { p = new URL(full).pathname; } catch { return; }
    if (seenPaths.has(p)) return;
    seenPaths.add(p);
    finalImageUrls.push(full);
  };
  if (contentHref && /^https?:\/\/(i|preview)\.redd\.it\//.test(contentHref)) addImage(contentHref);
  (dom.galleryJsonImages || []).forEach(addImage);
  dom.images.forEach(addImage);

  const images = finalImageUrls.map((u, i) => ({
    url: u,
    quality: i === 0 ? "Original" : `Image ${i + 1}`,
    label: i === 0 ? "Original" : `Image ${i + 1}`,
    ext: (u.match(/\.([a-z0-9]+)(?:\?|$)/i) || [])[1] || "jpg",
    type: "image",
    mediaType: "image",
    thumbnail: u,
    _directUrl: u,
    _largeUrl: u,
  }));

  const formats = [];
  const audioFormats = [];

  if (isVideo) {
    let videoId = null;
    const m = (contentHref || dom.player.src || "").match(/v\.redd\.it\/([a-z0-9]+)/i);
    if (m) videoId = m[1];

    const hlsUrl = (dom.player.src && dom.player.src.startsWith("http")) ? dom.player.src : (videoId ? `https://v.redd.it/${videoId}/HLSPlaylist.m3u8` : null);

    // Direct muxed MP4 variants (video+audio) from packaged-media-json
    const packagedVariants = [];
    if (dom.player["packaged-media-json"]) {
      try {
        const pkg = JSON.parse(dom.player["packaged-media-json"]);
        for (const p of (pkg.playbackMp4s?.permutations || [])) {
          const src = p.source || p;
          if (src.url && src.dimensions) {
            packagedVariants.push({ url: src.url, height: src.dimensions.height, width: src.dimensions.width });
          }
        }
      } catch {}
    }

    // DASH MPD provides the SEPARATE audio track — the packaged CMAF_*.mp4
    // permutations are video-only, so every download needs this audio merged
    // in (also powers the "extract audio" option).
    let mpdVideo = [];
    let mpdAudio = [];
    if (videoId) {
      try {
        const mpdRes = await httpGetString(`https://v.redd.it/${videoId}/DASHPlaylist.mpd`);
        if (mpdRes.status === 200) {
          const q = parseMpd(mpdRes.body);
          mpdVideo = q.filter((x) => x.type === "video");
          mpdAudio = q.filter((x) => x.type === "audio").sort((a, b) => b.bandwidth - a.bandwidth);
        }
      } catch (e) {
        logger.warn(`Reddit: MPD fetch failed for ${videoId}: ${e.message}`);
      }
    }
    const dashAudioUrl = mpdAudio.length > 0 ? `https://v.redd.it/${videoId}/${mpdAudio[0].baseUrl}` : null;

    const tierSource = packagedVariants.length > 0
      ? packagedVariants
      : mpdVideo.map((v) => ({ url: `https://v.redd.it/${videoId}/${v.baseUrl}`, height: v.height, width: v.width, bitrate: v.bitrate }));

    for (const v of tierSource.slice().sort((a, b) => (b.height || 0) - (a.height || 0))) {
      const height = v.height || null;
      const quality = height ? `${height}p` : "unknown";
      formats.push({
        itag: `reddit_${quality.replace(/\D/g, "") || "u"}`,
        quality,
        label: quality,
        ext: "mp4",
        width: v.width || null,
        height,
        fps: null,
        vcodec: "h264",
        acodec: dashAudioUrl ? "aac" : null,
        type: "video",
        mediaType: "video",
        thumbnail,
        _directUrl: v.url,
        _baseVideoUrl: v.url,
        _baseAudioUrl: dashAudioUrl,
      });
    }

    // Best quality: highest-res muxed MP4 is the default download (full length).
    // HLS is only used as a fallback when no direct MP4 variants exist.
    if (formats.length === 0 && hlsUrl) {
      formats.push({
        itag: "reddit_best",
        quality: "Best (HLS)",
        label: "Best (HLS)",
        ext: "mp4",
        width: null,
        height: null,
        fps: null,
        vcodec: "h264",
        acodec: "aac",
        type: "video",
        mediaType: "video",
        thumbnail,
        _directUrl: hlsUrl,
        _baseVideoUrl: hlsUrl,
        _baseAudioUrl: null,
      });
    }

    // Audio extraction source (highest-bitrate DASH audio)
    const audioSource = dashAudioUrl || (formats[0] ? formats[0]._directUrl : null);
    if (audioSource) {
      audioFormats.push({
        itag: "reddit_audio",
        quality: "Audio",
        label: "Audio",
        ext: "m4a",
        acodec: "aac",
        type: "audio",
        mediaType: "audio",
        thumbnail,
        _directUrl: audioSource,
        _baseVideoUrl: audioSource,
        _baseAudioUrl: null,
      });
    }

    if (formats.length === 0) {
      throw new AppError("Could not find any playable video for this Reddit post.", 400);
    }
  }

  if (formats.length === 0 && images.length === 0) {
    if (contentHref && /^https?:\/\//.test(contentHref) && !/redd\.it/.test(contentHref) && !/reddit\.com/.test(contentHref)) {
      throw new AppError(
        `This Reddit post is a link to ${domain || "an external website"} (${contentHref}). Paste that link directly into the downloader instead.`,
        400
      );
    }
    throw new AppError(
      "No downloadable media found in this Reddit post. The post may be text-only, deleted, or the media type is not supported.",
      400
    );
  }

  logger.info(`Reddit: post ${postId} -> ${formats.length} video formats, ${audioFormats.length} audio, ${images.length} images`);

  return {
    title,
    thumbnail: thumbnail || images[0]?.url || null,
    duration: dom.duration || null,
    author,
    platform: "Reddit",
    platformKey: "REDDIT",
    url,
    formats,
    audioFormats,
    images,
  };
}

async function downloadRedditVideo(videoUrl, audioUrl, outputPath) {
  if (!videoUrl) throw new AppError("No video URL provided for Reddit download", 500);

  // HLS muxed stream (audio+video) → ffmpeg. The manifest and every segment
  // URI are validated through the SSRF guard before ffmpeg fetches anything.
  if (videoUrl.includes(".m3u8")) {
    await assertHlsManifestSafe(videoUrl, {
      timeout: 30000,
      headers: { Referer: "https://www.reddit.com/" },
    });
    const ffmpeg = ffmpegBin("ffmpeg");
    try {
      await execFileAsync(ffmpeg, ["-y", "-user_agent", UA, "-i", videoUrl, "-c", "copy", "-bsf:a", "aac_adtstoasc", outputPath], { timeout: 120000 });
      return;
    } catch (err) {
      try { fs.unlinkSync(outputPath); } catch {}
      throw new AppError(`Failed to download Reddit HLS video: ${err.message}`, 500);
    }
  }

  // Direct muxed MP4 (audio included) — no merge needed. Stream to disk
  // instead of buffering the whole video in memory.
  if (!audioUrl) {
    await ssrfToFile(videoUrl, outputPath, {
      headers: { "User-Agent": UA, Referer: "https://www.reddit.com/", Accept: "*/*" },
      timeout: 60000,
    });
    return;
  }

  // Separate video + audio → merge with ffmpeg. Stream both to disk.
  const videoTmp = outputPath + ".video.dl";
  const audioTmp = outputPath + ".audio.dl";
  await ssrfToFile(videoUrl, videoTmp, {
    headers: { "User-Agent": UA, Referer: "https://www.reddit.com/", Accept: "*/*" },
    timeout: 60000,
  });
  await ssrfToFile(audioUrl, audioTmp, {
    headers: { "User-Agent": UA, Referer: "https://www.reddit.com/", Accept: "*/*" },
    timeout: 60000,
  });

  const videoPath = outputPath + ".video.mp4";
  const audioPath = outputPath + ".audio.m4a";

  fs.renameSync(videoTmp, videoPath);
  fs.renameSync(audioTmp, audioPath);

  const ffmpeg = ffmpegBin("ffmpeg");
  try {
    await execFileAsync(ffmpeg, [
      "-i", videoPath,
      "-i", audioPath,
      "-c:v", "copy",
      "-c:a", "copy",
      "-y", outputPath,
    ], { timeout: 120000 });
  } catch (err) {
    if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
    throw new AppError(`Failed to merge Reddit video and audio: ${err.message}`, 500);
  } finally {
    try { fs.unlinkSync(videoPath); } catch {}
    try { fs.unlinkSync(audioPath); } catch {}
  }
}

async function downloadRedditImage(imageUrl, outputPath) {
  const res = await httpGet(imageUrl);
  if (res.status !== 200) throw new AppError(`Failed to download Reddit image (HTTP ${res.status})`, 500);
  fs.writeFileSync(outputPath, res.body);
}

module.exports = { getRedditInfo, downloadRedditVideo, downloadRedditImage };