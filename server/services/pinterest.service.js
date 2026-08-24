const { AppError } = require("../utils/errorFormatter");
const { ssrfBuffer, ssrfToFile, ssrfPost } = require("../utils/safeHttp");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function httpGet(url) {
  const { status, body, headers } = await ssrfBuffer(url, {
    headers: { Accept: "text/html" },
  });
  return { status, body: body.toString("utf8"), headers };
}

async function httpPost(url, postData, headers) {
  const { status, body } = await ssrfPost(
    url,
    Buffer.isBuffer(postData) ? postData : String(postData),
    { headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers } }
  );
  return { status, body: body.toString("utf8") };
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
  // Streams via ssrfToFile with SSRF validation on every redirect hop.
  await ssrfToFile(fileUrl, outputPath, {
    headers: { "User-Agent": UA, Referer: "https://www.pinterest.com/" },
    timeout: 30000,
  });
}

module.exports = { getPinInfo, downloadPinterestFile, parsePinUrl };
