/* global document */
const https = require("https");
const http = require("http");
const fs = require("fs");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";


function extractPostId(url) {
  // Alphanumeric post codes: threads.net/@user/post/CODE or threads.net/t/CODE or threads.net/CODE
  const m = url.match(/threads\.(?:net|com)\/(?:@[\w.-]+\/post\/|t\/)?([A-Za-z0-9_-]+)/);
  if (m && m[1] && !/^(?:@|post|t|embed|search|explore|about|privacy|terms|download|features|feedback|legal|help|login|logout|settings)$/i.test(m[1])) {
    return m[1];
  }
  return null;
}

function cleanUrl(s) {
  return s.replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "")
    .replace(/&amp;/g, "&");
}

function decodeHtmlEntities(str) {
  return String(str || "").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&#64;/g, "@").replace(/&apos;/g, "'");
}

function normalizeJson(html) {
  return html.replace(/\\{1,3}"/g, '"').replace(/\\\//g, "/");
}

// Extract JSON arrays like {"video_versions":[{...}]} from the page HTML.
// Meta serves the data either as plain JSON in a script tag or as escaped
// JSON inside a JS string; both are handled by normalizing first.
function extractJsonArrays(html, key) {
  const out = [];
  const norm = normalizeJson(html);
  const re = new RegExp('"' + key + '"\\s*:\\s*\\[', "g");
  let m;
  while ((m = re.exec(norm)) !== null) {
    // Start at the opening "[" itself so the bracket matcher counts it (depth 1).
    const i = m.index + m[0].length - 1;
    let depth = 0;
    let inStr = false;
    let j = i;
    for (; j < norm.length; j++) {
      const ch = norm[j];
      if (ch === '"') inStr = !inStr;
      else if (!inStr) {
        if (ch === "[") depth++;
        else if (ch === "]") { depth--; if (depth === 0) { j++; break; } }
      }
    }
    if (depth !== 0) continue;
    const raw = norm.slice(i, j);
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) out.push(arr);
    } catch {}
  }
  return out;
}

// Fallback: pull full-file (dash_baseline /m86/) mp4 URLs straight out of the
// page source. Drops static resources (rsrc.php), DASH byte-range fragments
// (bytestart=) and segment streams (/m367/, /m78/) that only 403 without a
// range request.
function extractMp4Urls(html) {
  const out = [];
  const re = /https?:\\?\/\\?\/[^"'<>\s]+?\.mp4[^"'<>\s]*/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const u = cleanUrl(m[0]);
    if (u.includes("static.cdninstagram.com") || u.includes("rsrc.php")) continue;
    if (u.includes("bytestart=")) continue;
    if (!/\/m86\//.test(u)) continue;
    if (u.includes("http") && (u.includes("fbcdn") || u.includes("scontent") || u.includes("cdninstagram"))) {
      out.push(u);
    }
  }
  return out;
}

function extractImageCandidates(html) {
  const out = [];
  for (const arr of extractJsonArrays(html, "candidates")) {
    for (const c of arr) {
      if (c && c.url && c.url.includes("http")) {
        out.push({ url: cleanUrl(c.url), width: c.width || null, height: c.height || null });
      }
    }
  }
  return out;
}

// Threads serves a single rendition per post; its signed "efg" query param is a
// base64 JSON blob whose encode_tag carries the native resolution and duration,
// e.g. xpv_progressive.INSTAGRAM.CAROUSEL_ITEM.C3.<b>720</b>.dash_baseline_1_v1
function decodeEfg(url) {
  try {
    const m = String(url).match(/efg=(eyJ[A-Za-z0-9_%=-]+)/);
    if (!m) return null;
    const json = JSON.parse(Buffer.from(decodeURIComponent(m[1]), "base64").toString("utf8"));
    const tag = json.encode_tag || json.vencode_tag || "";
    const pxMatch = tag.match(/(\d{3,4})\.dash_baseline/) || tag.match(/\.(\d{3,4})\./g);
    return {
      height: pxMatch ? parseInt(Array.isArray(pxMatch) ? pxMatch[pxMatch.length - 1].replace(/\./g, "") : pxMatch[1]) : null,
      duration: typeof json.duration_s === "number" ? json.duration_s : null,
    };
  } catch {
    return null;
  }
}

function formatDuration(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

async function scrapeThreadsPage(url) {
  const { getBrowser } = require("./browser.service");
  const browser = await getBrowser();

  for (let attempt = 1; attempt <= 5; attempt++) {
    const page = await browser.newPage();
    let docHtml = null;
    try {
      page.on("response", async (response) => {
        try {
          if (response.request().resourceType() === "document") {
            docHtml = await response.text();
          }
        } catch {}
      });

      await page.setViewport({ width: 1280, height: 900 });
      await page.setUserAgent(UA);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      try { await page.waitForNetworkIdle({ timeout: 8000, idleTime: 1500 }); } catch {}
      await new Promise((r) => setTimeout(r, 2500));

      const innerHtml = await page.evaluate(() => document.documentElement.innerHTML);

      const html = `${docHtml || ""}\n${innerHtml || ""}`;

      // Restrict media extraction to the main post — replies ("thread_items")
      // also embed candidate arrays and would inflate the result with their media.
      const threadIdx = html.indexOf('"thread_items"');
      const mediaRegion = threadIdx > 0 ? html.slice(0, threadIdx) : html;

      const videoEntries = [];
      for (const arr of extractJsonArrays(mediaRegion, "video_versions")) {
        for (const v of arr) {
          if (v && v.url && v.url.includes("http")) {
            videoEntries.push({ url: cleanUrl(v.url), width: v.width || null, height: v.height || null });
          }
        }
      }

      // Fallback when the video_versions arrays could not be parsed
      const seenFallback = new Set();
      for (const u of extractMp4Urls(mediaRegion)) {
        if (!videoEntries.some((v) => v.url === u) && !seenFallback.has(u)) {
          seenFallback.add(u);
          videoEntries.push({ url: u, width: null, height: null });
        }
      }

      const images = extractImageCandidates(mediaRegion);

      let title = null;
      const titleMatch = html.match(/property="og:title"\s+content="([^"]+)"/i)
        || html.match(/content="([^"]+)"\s+property="og:title"/i)
        || html.match(/<title[^>]*>([^<]+)<\/title>/i);
      if (titleMatch) title = decodeHtmlEntities(cleanUrl(titleMatch[1])).replace(/\s*[|-]\s*Threads.*$/i, "").trim();

      let thumbnail = null;
      const thumbMatch = html.match(/property="og:image"\s+content="([^"]+)"/i)
        || html.match(/content="([^"]+)"\s+property="og:image"/i);
      if (thumbMatch) thumbnail = cleanUrl(thumbMatch[1]);

      let author = null;
      const authorMatch = html.match(/"username"\s*:\s*"([\w.-]+)"/i);
      if (authorMatch) author = authorMatch[1].replace(/^@/, "").trim();

      const hasRealVideo = videoEntries.length > 0;
      const hasRealImage = images.length > 0;

      // If the page signals the post contains video but we found no video URL yet,
      // keep retrying — Meta serves data-less variants that omit the video payload.
      const videoSignals = /"media_type":2|"is_video":true|video_dash_manifest":"|"video_versions":\[/.test(normalizeJson(html));
      if (videoSignals && !hasRealVideo) {
        logger.warn(`Threads: attempt ${attempt} has video signals but no video URL, retrying`);
      } else if (hasRealVideo || hasRealImage) {
        return { title, author, thumbnail, videoEntries, images, docHtml: html };
      }

      logger.warn(`Threads: attempt ${attempt} returned no media, retrying`);
    } catch (err) {
      logger.warn(`Threads: attempt ${attempt} failed: ${err.message}`);
    } finally {
      await page.close().catch(() => {});
    }
  }

  return null;
}

async function getThreadsInfo(url) {
  const postId = extractPostId(url);
  if (!postId) {
    throw new AppError("Invalid Threads URL. Supported: threads.net/@user/post/{id} or threads.net/t/{id}", 400);
  }

  logger.info(`Threads: scraping post ${postId}`);

  const scraped = await scrapeThreadsPage(url);

  if (!scraped) {
    throw new AppError(
      "Could not load this Threads post. It may be private, deleted, or the content format is not supported.",
      400
    );
  }

  const { title, author, thumbnail, videoEntries, images } = scraped;

  // Dedupe videos (first-seen wins), drop tiny DASH audio fragments.
  // Meta usually serves ONE rendition (type 101/102/103 share a URL).
  const seenVideos = new Set();
  const videos = [];
  for (const v of videoEntries) {
    if (!seenVideos.has(v.url)) {
      seenVideos.add(v.url);
      videos.push(v);
    }
  }

  const seenImages = new Map();
  for (const img of images) {
    // Profile pictures live in the /t51.2885-19/ CDN dir — not post media
    if (/\/t51\.2885-19\//.test(img.url)) continue;
    // The same photo is served at many sizes with different query params —
    // dedupe by CDN path and keep the largest variant of each.
    const key = (img.url.split("?")[0] || img.url).replace(/\.[a-z]+$/i, "");
    const area = (img.width || 0) * (img.height || 0);
    const existing = seenImages.get(key);
    if (!existing || area > (existing.width || 0) * (existing.height || 0)) {
      seenImages.set(key, img);
    }
  }
  const uniqueImages = [...seenImages.values()]
    .sort((a, b) => ((b.width || 0) * (b.height || 0)) - ((a.width || 0) * (a.height || 0)));

  // Poster: og:image first, else largest cover-frame candidate
  const posterUrl = thumbnail || uniqueImages[0]?.url || null;

  videos.sort((a, b) => (b.height || 0) - (a.height || 0));

  const nativePx = decodeEfg(videos[0]?.url)?.height || videos.find((v) => v.height)?.height || null;
  const durationSec = decodeEfg(videos[0]?.url)?.duration || null;

  // Tier plan: distinct renditions map to Original/Normal/Low in order; when
  // Meta serves fewer than three (typical), missing tiers are produced by
  // transcoding the original server-side so every post offers all three.
  const TIER_PLAN = [
    { quality: "Original", targetPx: null },
    { quality: "Normal", targetPx: 480 },
    { quality: "Low", targetPx: 360 },
  ];

  const videoFormats = [];
  videos.forEach((v, i) => {
    const tier = TIER_PLAN[i];
    if (!tier) {
      videoFormats.push({
        itag: `threads_${i}`,
        quality: `Video ${i + 1}`,
        label: `Video ${i + 1}${nativePx ? ` (${nativePx}p)` : ""}`,
        ext: "mp4",
        size: null,
        contentLength: 0,
        fps: null,
        width: v.width || null,
        height: v.height || nativePx,
        vcodec: "h264",
        acodec: "aac",
        abr: null,
        audio_channels: 2,
        type: "video+audio",
        mediaType: "video",
        thumbnail: posterUrl,
        _directUrl: v.url,
      });
      return;
    }
    const px = i === 0 ? nativePx : Math.min(tier.targetPx, nativePx || tier.targetPx);
    videoFormats.push({
      itag: `threads_${tier.quality.toLowerCase()}`,
      quality: tier.quality,
      label: `${tier.quality}${px ? ` (${px}p)` : ""}`,
      ext: "mp4",
      size: null,
      contentLength: 0,
      fps: null,
      width: v.width || null,
      height: i === 0 ? (v.height || nativePx) : tier.targetPx,
      vcodec: "h264",
      acodec: "aac",
      abr: null,
      audio_channels: 2,
      type: "video+audio",
      mediaType: "video",
      thumbnail: posterUrl,
      _directUrl: v.url,
      ...(i > 0 ? { _transcodeHeight: tier.targetPx } : {}),
    });
  });
  // Fill any remaining tiers via transcode of the original rendition.
  // Image-only posts have no video source — skip entirely.
  for (let i = videos.length; videos.length > 0 && i < TIER_PLAN.length; i++) {
    const tier = TIER_PLAN[i];
    const px = Math.min(tier.targetPx, nativePx || tier.targetPx);
    videoFormats.push({
      itag: `threads_${tier.quality.toLowerCase()}`,
      quality: tier.quality,
      label: `${tier.quality}${nativePx ? ` (${px}p)` : ""}`,
      ext: "mp4",
      size: null,
      contentLength: 0,
      fps: null,
      width: null,
      height: tier.targetPx,
      vcodec: "h264",
      acodec: "aac",
      abr: null,
      audio_channels: 2,
      type: "video+audio",
      mediaType: "video",
      thumbnail: posterUrl,
      _directUrl: videos[0].url,
      _transcodeHeight: tier.targetPx,
    });
  }

  const audioFormats = videos.length > 0 ? [{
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

  const imageFormats = uniqueImages.map((img, i) => ({
    itag: `img_${i}`,
    quality: `Image ${i + 1}`,
    label: `Photo ${i + 1}`,
    ext: "jpg",
    size: null,
    contentLength: 0,
    fps: null,
    width: img.width || null,
    height: img.height || null,
    vcodec: null,
    acodec: null,
    abr: null,
    audio_channels: null,
    type: "image",
    mediaType: "image",
    thumbnail: img.url,
    _directUrl: img.url,
    _largeUrl: img.url,
  }));

  // Video posts always expose their cover frame so the UI can show a preview
  if (videos.length > 0 && posterUrl && !imageFormats.some((f) => f._directUrl === posterUrl)) {
    imageFormats.unshift({
      itag: "thumb_0",
      quality: "Thumbnail",
      label: "Video Thumbnail",
      ext: "jpg",
      size: null,
      contentLength: 0,
      fps: null,
      width: uniqueImages[0]?.width || null,
      height: uniqueImages[0]?.height || null,
      vcodec: null,
      acodec: null,
      abr: null,
      audio_channels: null,
      type: "image",
      mediaType: "image",
      thumbnail: posterUrl,
      _directUrl: posterUrl,
      _largeUrl: posterUrl,
    });
  }

  if (videoFormats.length === 0 && imageFormats.length === 0) {
    throw new AppError(
      "No media found in this Threads post. It may be text-only, private, or the content format is not supported.",
      400
    );
  }

  logger.info(`Threads: post ${postId} -> ${videoFormats.length} video formats, ${audioFormats.length} audio, ${imageFormats.length} images`);

  return {
    title: title || "Threads Post",
    thumbnail: posterUrl,
    duration: formatDuration(durationSec),
    author,
    platform: "Threads",
    platformKey: "THREADS",
    url,
    formats: videoFormats.filter((f) => f.mediaType === "video"),
    audioFormats,
    images: imageFormats,
  };
}

async function downloadThreadsFile(fileUrl, outputPath) {
  return new Promise((resolve, reject) => {
    const doRequest = (reqUrl, redirects = 0) => {
      if (redirects > 10) return reject(new AppError("Too many redirects", 500));
      const u = new URL(reqUrl);
      const mod = u.protocol === "https:" ? https : http;
      mod.get({
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers: {
          "User-Agent": UA,
          Referer: "https://www.threads.com/",
          Accept: "*/*",
        },
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const loc = res.headers.location.startsWith("http")
            ? res.headers.location
            : new URL(res.headers.location, reqUrl).href;
          return doRequest(loc, redirects + 1);
        }
        if (res.statusCode !== 200) {
          try { fs.unlinkSync(outputPath); } catch {}
          return reject(new AppError(`Failed to download Threads media (HTTP ${res.statusCode})`, 500));
        }
        const file = fs.createWriteStream(outputPath);
        res.pipe(file);
        file.on("finish", () => { file.end(); resolve(); });
        file.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
      }).on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
    };
    doRequest(fileUrl);
  });
}

module.exports = { getThreadsInfo, downloadThreadsFile };
