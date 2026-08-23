const fs = require("fs");
const path = require("path");
const https = require("https");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function parseVkAudioUrl(url) {
  // Share links look like /audio-2001448078_153448078_<hexhash>
  const m = url.match(/\/audio(-?\d+)_(\d+)/i);
  if (!m) return null;
  return { ownerId: m[1], audioId: m[2] };
}

function loadVkCookies() {
  try {
    const env = require("../config/env");
    const cookiesFile = env.COOKIES_FILE || path.join(__dirname, "..", "cookies.txt");
    if (!fs.existsSync(cookiesFile)) return "";
    const content = fs.readFileSync(cookiesFile, "utf-8");
    const cookies = [];
    for (const line of content.split("\n")) {
      if (!line || line.startsWith("#")) continue;
      const parts = line.split("\t");
      if (parts.length >= 7) cookies.push(`${parts[5]}=${parts[6]}`);
    }
    return cookies.join("; ");
  } catch {
    return "";
  }
}

function httpRequest(urlStr, headers, redirects = 0) {
  return new Promise((resolve, reject) => {
    try {
      const u = new URL(urlStr);
      const mod = u.protocol === "https:" ? https : require("http");
      const req = mod.get(
        {
          hostname: u.hostname,
          path: u.pathname + u.search,
          headers,
        },
        (res) => {
          if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 3) {
            res.resume();
            return resolve(httpRequest(new URL(res.headers.location, urlStr).href, headers, redirects + 1));
          }
          let d = "";
          res.on("data", (c) => (d += c));
          res.on("end", () => resolve({ status: res.statusCode, body: d }));
        }
      );
      req.setTimeout(15000, () => req.destroy(new Error("timeout")));
      req.on("error", reject);
    } catch (e) {
      reject(e);
    }
  });
}

// The al_audio.php payload has changed shape over the years — find the first
// usable track object wherever it is nested instead of trusting one path.
function findTrack(node, depth = 0) {
  if (!node || depth > 6 || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = findTrack(n, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (typeof node.url === "string" && /^https?:\/\//.test(node.url) && !/\.(js|css|jpg|png)/i.test(node.url)) {
    return node;
  }
  for (const v of Object.values(node)) {
    const hit = findTrack(v, depth + 1);
    if (hit) return hit;
  }
  return null;
}

function extractPayload(body) {
  const cleaned = body.replace(/^<!json>/i, "").trim();
  const start = cleaned.search(/[[{]/);
  if (start === -1) return null;
  try {
    return JSON.parse(cleaned.slice(start));
  } catch {
    return null;
  }
}

async function getVkAudioInfo(url) {
  const parsed = parseVkAudioUrl(url);
  if (!parsed) throw new AppError("Invalid VK audio URL", 400);

  const cookieStr = loadVkCookies();
  if (!cookieStr || !/(remixsid|remixstid|vk_ts|vk_mobile)/i.test(cookieStr)) {
    throw new AppError(
      "VK audio tracks are only served to logged-in users.\n\n" +
        'To enable VK audio downloads:\n' +
        '1. Install the "Get cookies.txt LOCALLY" browser extension\n' +
        "2. Log into vk.com in your browser\n" +
        "3. Export the site's cookies to a cookies.txt file\n" +
        "4. Upload it via the Cookies button in the downloader",
      401
    );
  }

  const baseHeaders = {
    "User-Agent": UA,
    Cookie: cookieStr,
    Referer: `https://vk.ru/audio${parsed.ownerId}_${parsed.audioId}`,
    "X-Requested-With": "XMLHttpRequest",
    Accept: "*/*",
  };

  const endpoints = [
    `https://vk.ru/al_audio.php?act=reload_audio&owner_id=${parsed.ownerId}&audio_id=${parsed.audioId}&al=1`,
    `https://vk.com/al_audio.php?act=reload_audio&owner_id=${parsed.ownerId}&audio_id=${parsed.audioId}&al=1`,
  ];

  let track = null;
  for (const ep of endpoints) {
    try {
      const r = await httpRequest(ep, baseHeaders);
      track = findTrack(extractPayload(r.body));
      if (track?.url) break;
    } catch (e) {
      logger.warn(`VK audio endpoint failed (${ep.slice(8, 40)}…): ${e.message}`);
    }
  }

  if (!track?.url) {
    throw new AppError(
      "Could not retrieve this VK audio track. Make sure your uploaded cookies.txt is fresh (re-export it while logged into vk.com) and that the track is available in your account.",
      400
    );
  }

  const artist = typeof track.artist === "string" ? track.artist : "";
  const name = typeof track.title === "string" ? track.title : "";
  const duration = Number(track.duration) || 0;

  const cover =
    (track.album && (track.album.thumb?.photo_600 || track.album.thumb?.photo_300 || track.album.thumb?.photo_120)) ||
    track.cover_url ||
    track.coverUrl ||
    null;

  const images = cover
    ? [{
        itag: "img_cover",
        quality: "Cover",
        label: "Cover Art",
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
        thumbnail: cover,
        _directUrl: cover,
        _largeUrl: cover,
        width: 400,
        height: 400,
      }]
    : [];

  const audioFormats = [{
    itag: "aud_0",
    quality: "128kbps",
    label: "MP3 Audio",
    ext: "mp3",
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: "none",
    acodec: "mp3",
    abr: 128,
    audio_channels: 2,
    type: "audio",
    mediaType: "audio",
    _directUrl: track.url,
  }];

  const mins = Math.floor(duration / 60);
  const secs = String(duration % 60).padStart(2, "0");

  return {
    title: [artist, name].filter(Boolean).join(" — ") || "VK audio",
    thumbnail: cover || null,
    duration: duration ? `${mins}:${secs}` : null,
    author: artist || null,
    platform: "VK",
    platformKey: "VK",
    url,
    formats: [],
    videoFormats: [],
    audioFormats,
    images,
  };
}

async function downloadVkAudioFile(fileUrl, outputPath) {
  const cookieStr = loadVkCookies();
  await new Promise((resolve, reject) => {
    const doReq = (target, redirects) => {
      try {
        const u = new URL(target);
        const mod = u.protocol === "https:" ? https : require("http");
        const req = mod.get(
          {
            hostname: u.hostname,
            path: u.pathname + u.search,
            headers: {
              "User-Agent": UA,
              Referer: "https://vk.ru/",
              ...(cookieStr ? { Cookie: cookieStr } : {}),
            },
          },
          (res) => {
            if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 4) {
              res.resume();
              return doReq(new URL(res.headers.location, target).href, redirects + 1);
            }
            if (res.statusCode !== 200) {
              res.resume();
              try { fs.unlinkSync(outputPath); } catch {}
              return reject(new AppError(`VK audio download failed (HTTP ${res.statusCode})`, 502));
            }
            const file = fs.createWriteStream(outputPath);
            res.pipe(file);
            file.on("finish", () => { file.end(); resolve(); });
            file.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
          }
        );
        req.setTimeout(60000, () => req.destroy(new Error("timeout")));
        req.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
      } catch (e) {
        reject(e);
      }
    };
    doReq(fileUrl, 0);
  }).catch((e) => {
    logger.error(`VK audio download error: ${e.message}`);
    throw e instanceof AppError ? e : new AppError(`Failed to download VK audio: ${e.message}`, 500);
  });
}

module.exports = { getVkAudioInfo, downloadVkAudioFile };
