const https = require("https");
const { AppError } = require("../utils/errorFormatter");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    https.get({ hostname: u.hostname, path: u.pathname + u.search, headers: { "User-Agent": UA, Accept: "text/html" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const loc = res.headers.location.startsWith("http") ? res.headers.location : new URL(res.headers.location, url).href;
        return httpGet(loc).then(resolve).catch(reject);
      }
      let d = ""; res.on("data", (c) => (d += c));
      res.on("end", () => resolve({ status: res.statusCode, body: d, headers: res.headers }));
    }).on("error", reject);
  });
}

function httpPost(url, postData, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: "POST",
      headers: { "User-Agent": UA, "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(postData), ...headers },
    }, (res) => {
      let d = ""; res.on("data", (c) => (d += c));
      res.on("end", () => resolve({ status: res.statusCode, body: d }));
    });
    req.on("error", reject); req.write(postData); req.end();
  });
}

function parseCookies(headers) {
  const raw = headers["set-cookie"];
  if (!raw) return {};
  const cookies = {};
  for (const c of (Array.isArray(raw) ? raw : [raw])) {
    const parts = c.split(";")[0].split("=");
    if (parts.length >= 2) cookies[parts[0].trim()] = parts.slice(1).join("=").trim();
  }
  return cookies;
}

function parsePinUrl(url) {
  const match = url.match(/pinterest\.com\/pin\/(\d+)/i);
  if (match) return { pinId: match[1] };
  return null;
}

async function resolveShortUrl(url) {
  if (url.includes("pin.it/")) {
    const r = await httpGet(url);
    const match = r.body.match(/pinterest\.com\/pin\/(\d+)/i);
    if (match) return { pinId: match[1], resolvedUrl: url };
  }
  return null;
}

async function getSession() {
  const r = await httpGet("https://www.pinterest.com/");
  const cookies = parseCookies(r.headers);
  const csrf = cookies["csrftoken"];
  if (!csrf) throw new AppError("Failed to get Pinterest session", 500);
  return { csrf, cookieStr: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ") };
}

async function fetchPinData(pinId, csrf, cookieStr) {
  const data = JSON.stringify({ options: { id: pinId, field_set_key: "detailed" }, context: {} });
  const postBody = `source_url=${encodeURIComponent(`/pin/${pinId}/`)}&data=${encodeURIComponent(data)}`;

  const r = await httpPost("https://www.pinterest.com/resource/PinResource/get/", postBody, {
    "Cookie": cookieStr, "X-CSRFToken": csrf, "X-Requested-With": "XMLHttpRequest",
    "Referer": `https://www.pinterest.com/pin/${pinId}/`, "Origin": "https://www.pinterest.com",
    "Accept": "application/json, text/javascript, */*, q=0.01",
  });

  if (r.status !== 200) return null;
  try {
    const result = JSON.parse(r.body);
    return result.resource_response?.data || null;
  } catch { return null; }
}

async function getPinInfo(url) {
  let parsed = parsePinUrl(url);
  if (!parsed) {
    const resolved = await resolveShortUrl(url);
    if (resolved) parsed = resolved;
    else throw new AppError("Invalid Pinterest URL. Supported: pinterest.com/pin/{id} or pin.it/shorturl", 400);
  }
  const { pinId } = parsed;

  const { csrf, cookieStr } = await getSession();
  const pin = await fetchPinData(pinId, csrf, cookieStr);

  if (!pin || !pin.images) {
    throw new AppError("Failed to fetch Pinterest pin data. The pin may have been deleted or is private.", 400);
  }

  const images = [];
  const sizes = { "orig": "Original", "736x": "Standard (736px)", "564x": "Medium (564px)", "474x": "Small (474px)", "236x": "Thumbnail (236px)" };
  let idx = 0;
  for (const [key, label] of Object.entries(sizes)) {
    const img = pin.images[key];
    if (img && img.url) {
      images.push({
        itag: `img_${idx}`,
        quality: label,
        label,
        ext: img.url.split(".").pop()?.split("?")[0] || "jpg",
        size: null,
        contentLength: 0,
        fps: null,
        vcodec: null,
        acodec: null,
        abr: null,
        audio_channels: null,
        type: "image",
        mediaType: "image",
        thumbnail: pin.images["736x"]?.url || pin.images["564x"]?.url || img.url,
        _directUrl: img.url,
        _largeUrl: img.url,
        width: img.width || null,
        height: img.height || null,
      });
      idx++;
    }
  }

  if (images.length === 0) {
    throw new AppError("No images found in this Pinterest pin.", 400);
  }

  return {
    title: pin.grid_title || pin.title || pin.description || `Pinterest Pin ${pinId}`,
    thumbnail: pin.images["736x"]?.url || pin.images["564x"]?.url || null,
    duration: null,
    author: pin.pinner?.full_name || pin.pinner?.username || null,
    platform: "Pinterest",
    platformKey: "PINTEREST",
    url,
    formats: [],
    audioFormats: [],
    images,
  };
}

async function downloadPinterestFile(fileUrl, outputPath) {
  const fs = require("fs");
  return new Promise((resolve, reject) => {
    const u = new URL(fileUrl);
    https.get({
      hostname: u.hostname, path: u.pathname + u.search,
      headers: { "User-Agent": UA, Referer: "https://www.pinterest.com/" },
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        const loc = res.headers.location.startsWith("http") ? res.headers.location : new URL(res.headers.location, fileUrl).href;
        return downloadPinterestFile(loc, outputPath).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        try { fs.unlinkSync(outputPath); } catch {}
        return reject(new AppError(`Failed to download image (HTTP ${res.statusCode})`, 500));
      }
      const file = fs.createWriteStream(outputPath);
      res.pipe(file);
      file.on("finish", () => { file.end(); resolve(); });
      file.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
    }).on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
  });
}

module.exports = { getPinInfo, downloadPinterestFile, parsePinUrl };
