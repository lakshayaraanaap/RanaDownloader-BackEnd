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

function httpGet(url, opts = {}) {
  const mod = url.startsWith("https") ? https : http;
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(url);
      const cookieStr = loadCookiesString();
      mod.get({
        hostname: u.hostname,
        path: u.pathname + u.search,
        headers: {
          "User-Agent": UA,
          Accept: opts.accept || "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
          "Accept-Encoding": "identity",
          ...(cookieStr ? { Cookie: cookieStr } : {}),
          ...opts.headers,
        },
      }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          const loc = res.headers.location.startsWith("http")
            ? res.headers.location
            : new URL(res.headers.location, url).href;
          return resolve(httpGet(loc, opts));
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf-8"), headers: res.headers }));
      }).on("error", reject);
    } catch (e) { reject(e); }
  });
}

function httpPost(url, postData, headers = {}) {
  const u = new URL(url);
  const cookieStr = loadCookiesString();
  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: u.hostname,
      path: u.pathname + u.search,
      method: "POST",
      headers: {
        "User-Agent": UA,
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(postData),
        ...(cookieStr ? { Cookie: cookieStr } : {}),
        ...headers,
      },
    }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf-8"), headers: res.headers }));
    });
    req.on("error", reject);
    req.write(postData);
    req.end();
  });
}

function parseShortcode(url) {
  let m = url.match(/instagram\.com\/p\/([\w-]+)/);
  if (m) return { shortcode: m[1], type: "post" };
  m = url.match(/instagram\.com\/reel\/([\w-]+)/);
  if (m) return { shortcode: m[1], type: "reel" };
  m = url.match(/instagram\.com\/tv\/([\w-]+)/);
  if (m) return { shortcode: m[1], type: "igtv" };
  return null;
}

function cleanUrl(s) {
  return s.replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
}

function dedupeUrls(urls) {
  const seen = new Set();
  return urls.filter((u) => {
    if (!u || seen.has(u)) return false;
    seen.add(u);
    return true;
  });
}

// DASH fragments / init segments / images are not standalone downloadable videos
function isDownloadableVideoUrl(u) {
  if (!u || typeof u !== "string" || !u.includes("http")) return false;
  const clean = u.split("?")[0];
  if (/\.(jpg|jpeg|png|webp|gif)/i.test(clean)) return false;
  if (u.includes("bytestart") || u.includes("byteend")) return false;
  if (/\.m4s/.test(clean)) return false;
  if (/_dashinit/.test(u) || /dashinit|video_dash|audio_dash/i.test(u)) return false;
  if (/\/o\d+\/v\/t\d+\/f\d+\//.test(u)) return false;
  return true;
}

function httpHead(url) {
  const mod = url.startsWith("https") ? https : http;
  return new Promise((resolve) => {
    try {
      const u = new URL(url);
      const req = mod.request({
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: "HEAD",
        headers: {
          "User-Agent": UA,
          Accept: "*/*",
        },
      }, (res) => {
        res.resume();
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          const loc = res.headers.location.startsWith("http")
            ? res.headers.location
            : new URL(res.headers.location, url).href;
          return resolve(httpHead(loc));
        }
        const contentLength = parseInt(res.headers["content-length"] || "0", 10) || 0;
        resolve({ status: res.statusCode, contentLength, contentType: res.headers["content-type"] || "" });
      });
      req.on("error", () => resolve({ status: 0, contentLength: 0, contentType: "" }));
      req.setTimeout(10000, () => { req.destroy(); resolve({ status: 0, contentLength: 0, contentType: "" }); });
      req.end();
    } catch {
      resolve({ status: 0, contentLength: 0, contentType: "" });
    }
  });
}

async function probeVideoUrls(urls) {
  const results = await Promise.allSettled(
    urls.map(async (url) => {
      const head = await httpHead(url);
      return { url, contentLength: head.contentLength || 0 };
    })
  );
  return results
    .filter((r) => r.status === "fulfilled")
    .map((r) => r.value)
    .sort((a, b) => b.contentLength - a.contentLength);
}

function extractVideoVersions(media) {
  const versions = [];
  if (media.video_versions && Array.isArray(media.video_versions)) {
    for (const v of media.video_versions) {
      if (v.url) {
        versions.push({
          url: cleanUrl(v.url),
          width: v.width || null,
          height: v.height || null,
          id: v.id || null,
        });
      }
    }
  }
  return versions;
}

function normalizeHeight(h) {
  if (!h) return null;
  const standards = [144, 240, 360, 480, 720, 1080, 1440, 2160];
  for (const s of standards) {
    if (Math.abs(h - s) <= 10) return s;
  }
  return h;
}

async function tryGraphQLOverlay(shortcode) {
  const images = [];
  let title = null;
  let author = null;
  let thumbnail = null;

  try {
    const overlayUrl = `https://www.instagram.com/p/${shortcode}/embed/?__a=1&__d=dis`;
    const r = await httpGet(overlayUrl, { accept: "application/json" });
    if (r.status !== 200) return null;

    let data;
    try { data = JSON.parse(r.body); } catch { return null; }

    const media = data?.graphql?.shortcode_media || data?.shortcode_media;
    if (!media) return null;

    author = media.owner?.username || null;
    title = media.edge_media_to_caption?.edges?.[0]?.node?.text || null;
    thumbnail = media.display_url || media.thumbnail_src || null;

    const videoVersions = [];
    if (media.is_video) {
      const versions = extractVideoVersions(media);
      if (versions.length > 0) {
        videoVersions.push(...versions);
      } else if (media.video_url) {
        videoVersions.push({ url: cleanUrl(media.video_url), width: null, height: null, id: null });
      }
    }

    if (media.display_url) {
      images.push(cleanUrl(media.display_url));
    }

    if (media.edge_sidecar_to_children?.edges) {
      for (const edge of media.edge_sidecar_to_children.edges) {
        const node = edge.node;
        if (node.is_video) {
          const nodeVersions = extractVideoVersions(node);
          if (nodeVersions.length > 0) {
            videoVersions.push(...nodeVersions);
          } else if (node.video_url) {
            videoVersions.push({ url: cleanUrl(node.video_url), width: null, height: null, id: null });
          }
        } else if (node.display_url) {
          images.push(cleanUrl(node.display_url));
        }
      }
    }

    return { images: dedupeUrls(images), videos: dedupeUrls(videoVersions.map((v) => v.url)), videoVersions, title, author, thumbnail };
  } catch (e) {
    logger.warn(`Instagram overlay API failed for ${shortcode}: ${e.message}`);
    return null;
  }
}

async function tryGraphQLQuery(shortcode) {
  const images = [];
  const videoVersions = [];
  let title = null;
  let author = null;
  let thumbnail = null;

  try {
    const postData = `variables=${encodeURIComponent(JSON.stringify({ shortcode }))}&doc_id=17888483320059182`;
    const r = await httpPost("https://www.instagram.com/graphql/query/", postData, {
      "X-IG-App-ID": "936619743392459",
      "X-Requested-With": "XMLHttpRequest",
      Referer: `https://www.instagram.com/p/${shortcode}/`,
    });

    if (r.status !== 200) return null;

    let result;
    try { result = JSON.parse(r.body); } catch { return null; }

    const media = result?.data?.shortcode_media;
    if (!media) return null;

    author = media.owner?.username || null;
    title = media.edge_media_to_caption?.edges?.[0]?.node?.text || null;
    thumbnail = media.display_url || media.thumbnail_src || null;

    if (media.is_video) {
      const versions = extractVideoVersions(media);
      if (versions.length > 0) {
        videoVersions.push(...versions);
      } else if (media.video_url) {
        videoVersions.push({ url: cleanUrl(media.video_url), width: null, height: null, id: null });
      }
    }

    if (media.display_url) {
      images.push(cleanUrl(media.display_url));
    }

    if (media.edge_sidecar_to_children?.edges) {
      for (const edge of media.edge_sidecar_to_children.edges) {
        const node = edge.node;
        if (node.is_video) {
          const nodeVersions = extractVideoVersions(node);
          if (nodeVersions.length > 0) {
            videoVersions.push(...nodeVersions);
          } else if (node.video_url) {
            videoVersions.push({ url: cleanUrl(node.video_url), width: null, height: null, id: null });
          }
        } else if (node.display_url) {
          images.push(cleanUrl(node.display_url));
        }
      }
    }

    return { images: dedupeUrls(images), videos: dedupeUrls(videoVersions.map((v) => v.url)), videoVersions, title, author, thumbnail };
  } catch (e) {
    logger.warn(`Instagram GraphQL query failed for ${shortcode}: ${e.message}`);
    return null;
  }
}

async function tryEmbedPage(shortcode) {
  const images = [];
  const videos = [];
  let title = null;
  let author = null;
  let thumbnail = null;

  try {
    const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/`;
    const r = await httpGet(embedUrl);
    if (r.status !== 200) return null;

    const html = r.body;

    const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
    if (titleMatch) {
      title = titleMatch[1].replace(/\s*[·•]\s*Instagram.*$/i, "").trim();
    }

    const authorMatch = html.match(/class="[^"]*username[^"]*"[^>]*>([^<]+)/i);
    if (authorMatch) author = authorMatch[1].replace(/^@/, "").trim();

    const thumbMatch = html.match(/property="og:image"\s+content="([^"]+)"/i)
      || html.match(/content="([^"]+)"\s+property="og:image"/i);
    if (thumbMatch) thumbnail = cleanUrl(thumbMatch[1]);

    // Extract video URLs from embed
    const videoPatterns = [
      /video_url["\s:=]+["']([^"']+)["']/gi,
      /"video_url"\s*:\s*"([^"]+)"/gi,
      /<video[^>]+src="([^"]+)"/gi,
      /data-video-url="([^"]+)"/gi,
      /"url"\s*:\s*"(https?:\/\/[^"]*\.mp4[^"]*)"/gi,
    ];
    for (const regex of videoPatterns) {
      let m;
      while ((m = regex.exec(html)) !== null) {
        const vUrl = cleanUrl(m[1]);
        if (vUrl && !vUrl.startsWith("data:") && vUrl.includes("http")) {
          videos.push(vUrl);
        }
      }
    }

    // Extract image URLs from embed
    const imgPatterns = [
      /<img[^>]+src="([^"]+)"/gi,
      /"display_url"\s*:\s*"([^"]+)"/gi,
      /data-src="([^"]+)"/gi,
    ];
    const seenImgUrls = new Set();
    for (const regex of imgPatterns) {
      let m;
      while ((m = regex.exec(html)) !== null) {
        const imgUrl = cleanUrl(m[1]);
        if (!imgUrl || imgUrl.startsWith("data:") || seenImgUrls.has(imgUrl)) continue;
        if (imgUrl.includes("scontent") || imgUrl.includes("fbcdn") || imgUrl.includes("cdninstagram")) {
          seenImgUrls.add(imgUrl);
          images.push(imgUrl);
        }
      }
    }

    // Try to extract JSON data from embed
    const jsonDataPatterns = [
      /window\.__additionalDataLoaded\s*\(\s*['"][^'"]*['"]\s*,\s*(\{[\s\S]*?\})\s*\)\s*;/,
      /window\._sharedData\s*=\s*(\{[\s\S]*?\})\s*;/,
      /"shortcode_media"\s*:\s*(\{[\s\S]*?\})\s*[,}]/,
    ];
    const embedVideoVersions = [];
    for (const pattern of jsonDataPatterns) {
      const dataMatch = html.match(pattern);
      if (dataMatch) {
        try {
          const data = JSON.parse(dataMatch[1]);
          const media = data?.shortcode_media || data;
          if (media?.is_video && media?.video_url) {
            videos.push(cleanUrl(media.video_url));
          }
          if (media?.is_video) {
            const versions = extractVideoVersions(media);
            if (versions.length > 0) embedVideoVersions.push(...versions);
          }
          if (media?.display_url) {
            images.push(cleanUrl(media.display_url));
          }
          if (media?.edge_sidecar_to_children?.edges) {
            for (const edge of media.edge_sidecar_to_children.edges) {
              const node = edge.node;
              if (node?.is_video && node?.video_url) videos.push(cleanUrl(node.video_url));
              if (node?.is_video) {
                const nodeVersions = extractVideoVersions(node);
                if (nodeVersions.length > 0) embedVideoVersions.push(...nodeVersions);
              }
              else if (node?.display_url) images.push(cleanUrl(node.display_url));
            }
          }
        } catch {}
      }
    }

    return { images: dedupeUrls(images), videos: dedupeUrls(videos), videoVersions: embedVideoVersions, title, author, thumbnail };
  } catch (e) {
    logger.warn(`Instagram embed page failed for ${shortcode}: ${e.message}`);
    return null;
  }
}

async function tryMainPage(shortcode) {
  const images = [];
  const videos = [];
  let title = null;
  const author = null;
  let thumbnail = null;

  try {
    const pageUrl = `https://www.instagram.com/p/${shortcode}/`;
    const r = await httpGet(pageUrl);
    if (r.status !== 200) return null;

    const html = r.body;

    const ogImage = html.match(/property="og:image"\s+content="([^"]+)"/i)
      || html.match(/content="([^"]+)"\s+property="og:image"/i);
    if (ogImage) thumbnail = cleanUrl(ogImage[1]);

    const ogTitle = html.match(/property="og:title"\s+content="([^"]+)"/i);
    if (ogTitle) title = cleanUrl(ogTitle[1]);

    const ogVideo = html.match(/property="og:video"\s+content="([^"]+)"/i)
      || html.match(/content="([^"]+)"\s+property="og:video"/i);
    if (ogVideo) videos.push(cleanUrl(ogVideo[1]));

    if (thumbnail) images.push(thumbnail);

    // Try to find JSON-LD data
    const jsonLdMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
    if (jsonLdMatch) {
      try {
        const ld = JSON.parse(jsonLdMatch[1]);
        if (ld?.image) {
          const imgs = Array.isArray(ld.image) ? ld.image : [ld.image];
          for (const img of imgs) {
            const imgUrl = typeof img === "string" ? img : img?.url;
            if (imgUrl) images.push(cleanUrl(imgUrl));
          }
        }
      } catch {}
    }

    return { images: dedupeUrls(images), videos: dedupeUrls(videos), videoVersions: [], title, author, thumbnail };
  } catch (e) {
    logger.warn(`Instagram main page failed for ${shortcode}: ${e.message}`);
    return null;
  }
}

async function getInstagramInfo(url) {
  const parsed = parseShortcode(url);
  if (!parsed) {
    throw new AppError("Invalid Instagram URL. Supported: instagram.com/p/{code}, /reel/{code}, /tv/{code}", 400);
  }

  const { shortcode, type } = parsed;
  logger.info(`Instagram: fetching ${type} ${shortcode}`);

  // Try methods in order of reliability
  let result = await tryGraphQLOverlay(shortcode);
  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    result = await tryGraphQLQuery(shortcode);
  }
  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    result = await tryEmbedPage(shortcode);
  }
  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    result = await tryMainPage(shortcode);
  }

  // Puppeteer fallback - renders JavaScript like a real browser
  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    try {
      const { scrapeUrl } = require("./browser.service");
      logger.info(`Instagram: trying Puppeteer for ${url.substring(0, 80)}...`);
      const media = await scrapeUrl(url, { timeout: 30000 });
      if (media && (media.images.length > 0 || media.videos.length > 0)) {
        // Fragment URLs (DASH segments) are not standalone playable videos — filter them out
        const isFragment = (u) => /\/o\d+\/v\/t\d+\/f\d+\//.test(u) || /\.m4s/.test(u) || /\.mp4\?.*segs=/.test(u) || /segm|frag/.test(u);
        const puppeteerVideos = [];
        const puppeteerVideoVersions = [];

        for (const v of media.videos) {
          const vUrl = typeof v === "string" ? v : v.url;
          if (!vUrl || isFragment(vUrl)) continue;
          puppeteerVideos.push(vUrl);
          if (typeof v === "object" && v.quality && v.quality !== "Default" && v.quality !== "Low") {
            puppeteerVideoVersions.push({ url: vUrl, width: null, height: null });
          }
        }

        if (media.videoVersions && media.videoVersions.length > 0) {
          const seenVV = new Set();
          for (const v of media.videoVersions) {
            if (!v.url || isFragment(v.url) || seenVV.has(v.url)) continue;
            seenVV.add(v.url);
            puppeteerVideos.push(v.url);
            puppeteerVideoVersions.push({ url: v.url, width: v.width || null, height: v.height || null });
          }
        }

        const seenVids = new Set();
        const finalVideos = [];
        for (const u of puppeteerVideos) {
          if (!u || seenVids.has(u)) continue;
          seenVids.add(u);
          finalVideos.push(u);
        }

        result = {
          images: dedupeUrls(media.images),
          videos: finalVideos,
          videoVersions: puppeteerVideoVersions,
          title: media.title || null,
          author: media.author || null,
          thumbnail: media.thumbnail || null,
        };
      }
    } catch (e) {
      logger.warn(`Instagram Puppeteer failed: ${e.message}`);
    }
  }

  if (!result || (result.images.length === 0 && result.videos.length === 0)) {
    throw new AppError(
      "No media found in this Instagram post. It may be private, deleted, or require authentication. Try uploading cookies via POST /api/cookies.",
      400
    );
  }

  const imageFormats = result.images.map((imgUrl, i) => ({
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

  if (result.thumbnail && imageFormats.length === 0) {
    imageFormats.push({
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

  const videoEntries = [];

  if (result.videoVersions && result.videoVersions.length > 0) {
    const seen = new Set();
    for (const v of result.videoVersions) {
      if (!isDownloadableVideoUrl(v.url) || seen.has(v.url)) continue;
      seen.add(v.url);
      videoEntries.push({ url: v.url, width: v.width, height: v.height });
    }
  }

  if (videoEntries.length === 0) {
    for (const vUrl of result.videos) {
      if (!isDownloadableVideoUrl(vUrl)) continue;
      videoEntries.push({ url: vUrl, width: null, height: null });
    }
  }

  if (videoEntries.length > 1) {
    try {
      const probed = await probeVideoUrls(videoEntries.map((v) => v.url));
      const probeMap = new Map(probed.map((p) => [p.url, p.contentLength]));
      for (const entry of videoEntries) {
        entry.contentLength = probeMap.get(entry.url) || 0;
      }
    } catch {
      logger.warn("Instagram: video HEAD probing failed, proceeding without size info");
    }
  }

  videoEntries.sort((a, b) => {
    const hA = normalizeHeight(a.height) || 0;
    const hB = normalizeHeight(b.height) || 0;
    if (hB !== hA) return hB - hA;
    return (b.contentLength || 0) - (a.contentLength || 0);
  });

  function sizeStr(bytes) {
    if (!bytes || bytes <= 0) return null;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function resLabel(entry) {
    const nh = normalizeHeight(entry.height);
    if (nh) return `${nh}p`;
    if (entry.height) return `${entry.height}p`;
    return null;
  }

  const videoFormats = videoEntries.map((entry, i) => {
    const res = resLabel(entry);
    const ss = sizeStr(entry.contentLength);
    const qualityLabel = res || `Video ${i + 1}`;
    const displayLabel = ss ? `${qualityLabel} (${ss})` : qualityLabel;

    return {
      itag: `vid_${i}`,
      quality: qualityLabel,
      label: displayLabel,
      ext: "mp4",
      size: ss,
      contentLength: entry.contentLength || 0,
      fps: null,
      vcodec: "h264",
      acodec: "aac",
      abr: null,
      audio_channels: 2,
      type: "video+audio",
      mediaType: "video",
      _directUrl: entry.url,
      width: entry.width || null,
      height: entry.height || null,
    };
  });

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
    title: result.title || `Instagram ${type}`,
    thumbnail: result.thumbnail || result.images[0] || null,
    duration: null,
    author: result.author || null,
    platform: "Instagram",
    platformKey: "INSTAGRAM",
    url,
    formats: videoFormats,
    videoFormats,
    audioFormats,
    images: imageFormats,
  };
}

async function downloadInstagramFile(fileUrl, outputPath) {
  const fs = require("fs");
  return new Promise((resolve, reject) => {
    const cookieStr = loadCookiesString();
    const doRequest = (reqUrl) => {
      try {
        const u = new URL(reqUrl);
        const mod = u.protocol === "https:" ? https : http;
        mod.get({
          hostname: u.hostname,
          path: u.pathname + u.search,
          headers: {
            "User-Agent": UA,
            Referer: "https://www.instagram.com/",
            Accept: "*/*",
            ...(cookieStr ? { Cookie: cookieStr } : {}),
          },
        }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const loc = res.headers.location.startsWith("http")
              ? res.headers.location
              : new URL(res.headers.location, reqUrl).href;
            return doRequest(loc);
          }
          if (res.statusCode !== 200) {
            try { fs.unlinkSync(outputPath); } catch {}
            return reject(new AppError(`Failed to download Instagram media (HTTP ${res.statusCode})`, 500));
          }
          const file = fs.createWriteStream(outputPath);
          res.pipe(file);
          file.on("finish", () => { file.end(); resolve(); });
          file.on("error", (err) => {
            try { fs.unlinkSync(outputPath); } catch {}
            reject(err);
          });
        }).on("error", (err) => {
          try { fs.unlinkSync(outputPath); } catch {}
          reject(err);
        });
      } catch (e) {
        try { fs.unlinkSync(outputPath); } catch {}
        reject(e);
      }
    };
    doRequest(fileUrl);
  });
}

module.exports = { getInstagramInfo, downloadInstagramFile, parseShortcode };
