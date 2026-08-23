const https = require("https");
const http = require("http");
const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");
/* global document, location */
const logger = require("../utils/logger");
const { AppError } = require("../utils/errorFormatter");
const { ffmpegBin } = require("../utils/ffmpegPath");

const execFileAsync = promisify(execFile);

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Rumble blocks datacenter/plain-HTTP clients at Cloudflare (HTTP 403), so
// yt-dlp cannot always reach the site. A real Chrome gets through, and the
// page itself exposes the player config via the embedJS endpoint:
//   https://rumble.com/embedJS/u3/?request=video&ver=2&v=<id>
// whose payload carries per-quality renditions under "ua":
//   ua.tar.<height>.url     → HLS chunklist (quality ladder)
//   ua.timeline.<height>.url → progressive MP4 (low-res fallback track)
//   ua.hls.auto.url         → master HLS playlist
function formatDuration(seconds) {
  if (!seconds || seconds < 1) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function normalizeRumbleUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    // Keep the slug — Rumble 404s bare /v<id>.html URLs; only embed/shorts
    // paths need converting to the plain form.
    const emb = u.pathname.match(/\/(?:embed|shorts)\/(v[a-z0-9]+)/i);
    if (emb) return `https://rumble.com/${emb[1]}.html`;
    return `https://rumble.com${u.pathname}`.replace(/\/+$/, "");
  } catch {
    return rawUrl;
  }
}

function isHlsUrl(u) {
  return /\.m3u8(\?|$)/i.test(String(u || "")) || /r_file=chunklist/i.test(String(u || ""));
}

async function fetchPlayerConfig(page, canonicalHref, videoIdHint) {
  return page.evaluate(async (href, hint) => {
    let v = hint || null;
    try {
      const link = href ? document.querySelector('link[rel="canonical"]') : null;
      const m = (link && link.href || href || "").match(/\/(v[a-z0-9]+)(?:[-.][^/]*)?\.html?/i);
      if (m) v = m[1];
    } catch {}
    if (!v) {
      const wm = location.href.match(/\/(v[a-z0-9]+)(?:[-.][^/]*)?\.html?/i);
      if (wm) v = wm[1];
    }
    if (!v) return { error: "Could not determine Rumble video id" };

    // Fetch from within the page context so the request carries the browser's
    // Cloudflare clearance cookies.
    const res = await fetch(`https://rumble.com/embedJS/u3/?request=video&ver=2&v=${encodeURIComponent(v)}`, {
      credentials: "include",
    });
    if (!res.ok) return { error: `embedJS returned HTTP ${res.status}` };
    const j = await res.json();

    const formats = [];
    const seen = new Set();
    const ua = j.ua || {};
    const push = (url, height, kind) => {
      if (!url || typeof url !== "string" || !/^https?:\/\//.test(url)) return;
      const key = url.split("?")[0] + "|" + height;
      if (seen.has(key)) return;
      seen.add(key);
      formats.push({
        url,
        height: height || null,
        kind,
        fps: (kind === "tar" && height && j.fps) || null,
      });
    };
    for (const [key, val] of Object.entries(ua.tar || {})) {
      const h = parseInt(key, 10) > 1080 ? null : parseInt(key, 10);
      push(val && val.url, h, "tar");
    }
    for (const [key, val] of Object.entries(ua.timeline || {})) {
      const h = parseInt(key, 10);
      if (Number.isNaN(h)) continue;
      push(val && val.url, h, "timeline");
    }
    if (ua.hls && ua.hls.url) push(ua.hls.url, null, "auto");

    let thumb = j.image || null;
    try {
      const oi = document.querySelector('meta[property="og:image"]');
      if (oi && oi.content) thumb = oi.content;
    } catch {}

    return {
      videoId: v,
      title: j.title || null,
      author: j.author && (j.author.name || j.author.username) || null,
      duration: j.duration || null,
      live: !!j.live,
      thumb,
      formats,
    };
  }, canonicalHref, videoIdHint);
}

async function getRumbleInfo(rawUrl) {
  const url = normalizeRumbleUrl(rawUrl);
  logger.info(`Rumble: extracting via browser ${url}`);

  let scraped;
  try {
    const { getBrowser } = require("./browser.service");
    const browser = await getBrowser();
    const page = await browser.newPage();
    try {
      await page.setViewport({ width: 1366, height: 900 });
      await page.setUserAgent(UA);
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
      try { await page.waitForNetworkIdle({ timeout: 8000, idleTime: 800 }); } catch {}
      await new Promise((r) => setTimeout(r, 2500));

      const title = await page.title().catch(() => "");
      if (/404 video not found|page not found/i.test(title || "")) {
        throw new AppError("This Rumble video was not found. It may have been deleted.", 404);
      }

      scraped = await fetchPlayerConfig(page, url, null);
      // The player config request can race page initialization — retry a few
      // times before giving up.
      for (let attempt = 0; attempt < 3 && (scraped.error || (!scraped.live && scraped.formats.length === 0)); attempt++) {
        await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
        try {
          const again = await fetchPlayerConfig(page, url, null);
          if (!again.error && (again.formats.length > 0 || again.live)) {
            scraped = again;
            break;
          }
        } catch {}
      }
      if (scraped.error) throw new AppError(`Rumble: ${scraped.error}`, 400);

      // Live streams expose only the auto HLS playlist — open the player once
      // so the playlist URL is fresh, then proceed with what we have.
      if (scraped.formats.length === 0 && !scraped.live) {
        throw new AppError("No downloadable streams found for this Rumble video.", 400);
      }
    } finally {
      await page.close().catch(() => {});
    }
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      "Could not load this Rumble page. The video may have been deleted or the site is blocking requests.",
      502
    );
  }

  const thumbnail = scraped.thumb || null;

  const buildImage = (imgUrl, i, label) => ({
    itag: `rum_img_${i}`,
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

  // Prefer progressive MP4 renditions, then quality-labeled HLS, then auto HLS.
  const formats = [];
  const progressive = scraped.formats.filter((f) => f.kind === "timeline" && !isHlsUrl(f.url));
  const hlsLadder = scraped.formats.filter((f) => f.kind === "tar" && f.height && isHlsUrl(f.url));
  const hlsAuto = scraped.formats.filter((f) => (f.kind === "auto" || f.kind === "tar") && !f.height && isHlsUrl(f.url));

  for (const f of progressive.sort((a, b) => (b.height || 0) - (a.height || 0))) {
    formats.push({
      itag: `rum_p_${formats.length}`,
      quality: `${f.height}p`,
      label: `${f.height}p (MP4)`,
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
      thumbnail,
      _directUrl: f.url,
      _largeUrl: f.url,
      width: null,
      height: f.height,
    });
  }
  for (const f of hlsLadder.sort((a, b) => (b.height || 0) - (a.height || 0))) {
    formats.push({
      itag: `rum_h_${formats.length}`,
      quality: `${f.height}p`,
      label: `${f.height}p${f.fps ? ` ${Math.round(f.fps)}fps` : ""}`,
      ext: "mp4",
      size: null,
      contentLength: 0,
      fps: f.fps || null,
      vcodec: "h264",
      acodec: "aac",
      abr: null,
      audio_channels: 2,
      type: "video+audio",
      mediaType: "video",
      thumbnail,
      _directUrl: f.url,
      _largeUrl: f.url,
      _hls: true,
      width: null,
      height: f.height,
    });
  }
  if (formats.length === 0 && hlsAuto.length > 0) {
    formats.push({
      itag: "rum_auto",
      quality: scraped.live ? "LIVE" : "Best available",
      label: scraped.live ? "Live stream (HLS)" : "Best available (HLS)",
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
      thumbnail,
      _directUrl: hlsAuto[0].url,
      _largeUrl: hlsAuto[0].url,
      _hls: true,
      width: null,
      height: null,
    });
  }

  if (formats.length === 0) {
    throw new AppError("No downloadable media found on this Rumble page.", 400);
  }

  const audioFormats = [{
    itag: "rum_audio",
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
    _directUrl: formats[0]._directUrl,
    _largeUrl: formats[0]._directUrl,
    _hls: !!formats[0]._hls,
  }];

  const images = [];
  if (thumbnail) images.push(buildImage(thumbnail, 0, "Thumbnail"));

  return {
    title: scraped.title || "Rumble video",
    thumbnail,
    duration: scraped.live ? "LIVE" : formatDuration(scraped.duration),
    author: scraped.author,
    platform: "Rumble",
    platformKey: "RUMBLE",
    url,
    formats,
    audioFormats,
    images,
  };
}

function downloadRumbleFile(fileUrl, outputPath) {
  return new Promise((resolve, reject) => {
    const doRequest = (reqUrl, redirects) => {
      try {
        const u = new URL(reqUrl);
        const mod = u.protocol === "https:" ? https : http;
        const req = mod.get({
          hostname: u.hostname,
          path: u.pathname + u.search,
          headers: {
            "User-Agent": UA,
            Referer: "https://rumble.com/",
            Accept: "*/*",
          },
        }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
            res.resume();
            const loc = res.headers.location.startsWith("http")
              ? res.headers.location
              : new URL(res.headers.location, reqUrl).href;
            return doRequest(loc, redirects + 1);
          }
          if (res.statusCode !== 200) {
            res.resume();
            try { fs.unlinkSync(outputPath); } catch {}
            return reject(new AppError(`Failed to download Rumble media (HTTP ${res.statusCode})`, 500));
          }
          const file = fs.createWriteStream(outputPath);
          res.pipe(file);
          file.on("finish", () => file.close(resolve));
          file.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
        }).on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
        req.setTimeout(60000, () => {
          req.destroy();
          try { fs.unlinkSync(outputPath); } catch {}
          reject(new AppError("Rumble download timed out", 504));
        });
      } catch (e) {
        try { fs.unlinkSync(outputPath); } catch {}
        reject(e);
      }
    };
    doRequest(fileUrl, 0);
  });
}

async function downloadRumbleHls(hlsUrl, outputPath) {
  const ffmpeg = ffmpegBin("ffmpeg");
  const args = [
    "-y", "-headers", `Referer: https://rumble.com/\r\nUser-Agent: ${UA}\r\n`,
    "-i", hlsUrl,
    "-c", "copy", "-bsf:a", "aac_adtstoasc",
    outputPath,
  ];
  try {
    await execFileAsync(ffmpeg, args, { timeout: 300000, maxBuffer: 10 * 1024 * 1024 });
  } catch (err) {
    try { fs.unlinkSync(outputPath); } catch {}
    throw new AppError(`Failed to download Rumble HLS video: ${err.message}`, 500);
  }
}

async function downloadRumbleMedia(format, outputPath) {
  if (format._hls || isHlsUrl(format._directUrl)) {
    await downloadRumbleHls(format._directUrl, outputPath);
  } else {
    await downloadRumbleFile(format._directUrl, outputPath);
  }
}

module.exports = { getRumbleInfo, downloadRumbleMedia, downloadRumbleFile, downloadRumbleHls, normalizeRumbleUrl };
