const http = require("http");
const https = require("https");
const fs = require("fs");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { assertPublicHttpUrl, makeGuardedLookup } = require("./ssrfGuard");
const { AppError } = require("./errorFormatter");
const { limits } = require("../config/limits");
const logger = require("../utils/logger");
const env = require("../config/env");

// Optional outbound proxy (residential/ISP) routed through the same YTDLP_PROXY
// used by yt-dlp so the entire scraped media exits from a trusted IP instead of
// the datacenter. Empty string = direct connections (free-proxy pool fallback).
const proxyAgent = env.YTDLP_PROXY ? new HttpsProxyAgent(env.YTDLP_PROXY) : null;

/**
 * Central SSRF-guarded HTTP client.
 *
 * Every outbound fetch performed on behalf of a user-supplied URL must go
 * through here: each hop (initial request and every redirect target) is
 * re-validated with assertPublicHttpUrl() so a redirect cannot be used to
 * reach loopback / private-network / metadata addresses, and the connect-time
 * DNS resolution is validated too (anti-rebinding).
 */

// One shared hook instance — it is stateless.
const guardedLookup = makeGuardedLookup();

const DEFAULT_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MAX_REDIRECTS_DEFAULT = () => limits.maxRedirects;
const TIMEOUT_DEFAULT = () => limits.requestTimeoutMs;
const MAX_BYTES_DEFAULT = () => limits.maxRemoteBytes;

function absoluteRedirect(location, baseUrl) {
  try {
    return new URL(location, baseUrl).href;
  } catch {
    return null;
  }
}

function destroyQuietly(res) {
  if (res && typeof res.destroy === "function") res.destroy();
}

/**
 * Perform a GET, validating every redirect hop.
 * Resolves with the final http.IncomingMessage plus `finalUrl`.
 */
async function ssrfRequest(urlString, opts = {}) {
  const {
    headers = {},
    timeout = TIMEOUT_DEFAULT(),
    maxRedirects = MAX_REDIRECTS_DEFAULT(),
    method = "GET",
    maxBytes = Infinity,
  } = opts;

  let currentUrl = urlString;
  let hop = 0;
  let received = 0;
  let sizeExceeded = false;

  for (;;) {
    const url = await assertPublicHttpUrl(currentUrl);
    const mod = url.protocol === "https:" ? https : http;

    const res = await new Promise((resolve, reject) => {
      let settled = false;
      const requestOptions = {
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method: method.toUpperCase(),
        headers: { "User-Agent": DEFAULT_UA, ...headers },
        lookup: guardedLookup,
      };
      if (proxyAgent) {
        requestOptions.agent = proxyAgent;
      }
      const req = mod.request(
        requestOptions,
        (r) => {
          settled = true;
          resolve(r);
        }
      );
      req.on("error", reject);
      req.setTimeout(timeout, () => {
        req.destroy();
        if (!settled) reject(new AppError(`Request timed out: ${url.host}`, 504));
      });
      req.end();
    });

    res.on("data", (chunk) => {
      received += chunk.length;
      if (received > maxBytes && !sizeExceeded) {
        sizeExceeded = true;
        destroyQuietly(res);
      }
    });

    const isRedirect =
      res.statusCode >= 300 &&
      res.statusCode < 400 &&
      Boolean(res.headers.location);

    if (!isRedirect) return Object.assign(res, { finalUrl: currentUrl });

    destroyQuietly(res);
    hop += 1;
    if (hop > maxRedirects) {
      throw new AppError("Too many redirects", 508);
    }
    const next = absoluteRedirect(res.headers.location, currentUrl);
    if (!next || !/^https?:/i.test(next)) {
      throw new AppError("Invalid redirect location", 502);
    }
    currentUrl = next;
  }
}

/** GET a URL fully into memory (with a size cap). */
async function ssrfBuffer(urlString, opts = {}) {
  const { maxBytes = MAX_BYTES_DEFAULT() } = opts;
  const res = await ssrfRequest(urlString, opts);

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    res.on("data", (c) => {
      size += c.length;
      if (size > maxBytes) {
        destroyQuietly(res);
        reject(new AppError("Remote file exceeds maximum allowed size", 413));
        return;
      }
      chunks.push(c);
    });
    res.on("end", () =>
      resolve({
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
        finalUrl: res.finalUrl,
      })
    );
    res.on("error", reject);
  });
}

/**
 * GET a URL and stream it to a file on disk. The temp file is cleaned up on
 * any failure (network error, non-200 status, write error, size cap).
 */
async function ssrfToFile(urlString, outputPath, opts = {}) {
  const { maxBytes = MAX_BYTES_DEFAULT() } = opts;
  const res = await ssrfRequest(urlString, opts);

  return new Promise((resolve, reject) => {
    if (res.statusCode < 200 || res.statusCode >= 300) {
      destroyQuietly(res);
      try { fs.unlinkSync(outputPath); } catch (err) {
        logger.warn(`Failed to cleanup output file ${outputPath}: ${err.message}`);
      }
      reject(new AppError(`Failed to download media (HTTP ${res.statusCode})`, 500));
      return;
    }

    const file = fs.createWriteStream(outputPath);
    // Attached at creation so it can never miss the event; resolves exactly
    // once when the descriptor is guaranteed released (Windows keeps the
    // path delete-locked until then).
    const closed = new Promise((resolve) => file.once("close", resolve));
    let failed = false;
    let received = 0;

    const fail = (err) => {
      if (failed) return;
      failed = true;
      destroyQuietly(res);
      file.destroy();
      // Reject only after the fd is released and the partial file removal
      // has completed, so callers never observe a locked or half-cleaned-up
      // state (Windows cannot unlink an open file).
      closed.then(() => {
        fs.unlink(outputPath, () =>
          reject(err instanceof AppError ? err : new AppError(err.message || "Download failed", 500))
        );
      });
    };

    res.on("data", (chunk) => {
      received += chunk.length;
      if (received > maxBytes) {
        fail(new AppError("Remote file exceeds maximum allowed size", 413));
      }
    });
    res.on("error", fail);
    file.on("error", fail);
    file.on("finish", () => {
      if (!failed) resolve({ statusCode: res.statusCode, finalUrl: res.finalUrl });
    });
    res.pipe(file);
  });
}

/** GET a URL as UTF-8 text (size-capped). */
async function ssrfText(urlString, opts = {}) {
  const { body } = await ssrfBuffer(urlString, opts);
  return body.toString("utf8");
}

/**
 * GET following redirects purely to observe headers (HEAD-style probe).
 * Resolves with { status, contentType, contentLength, finalUrl }.
 * Falls back to a ranged GET when the server rejects HEAD.
 */
async function ssrfHead(urlString, opts = {}) {
  const attempt = async (method) => {
    const res = await ssrfRequest(urlString, { ...opts, method });
    destroyQuietly(res);
    return {
      status: res.statusCode,
      contentType: res.headers["content-type"] || null,
      contentLength: res.headers["content-length"]
        ? parseInt(res.headers["content-length"], 10)
        : null,
      acceptRanges: res.headers["accept-ranges"] || null,
      finalUrl: res.finalUrl,
    };
  };
  try {
    return await attempt("HEAD");
  } catch (err) {
    // Some CDNs choke on HEAD; retry once with a 0-byte range GET.
    if (err instanceof AppError && err.statusCode >= 400) throw err;
    const res = await ssrfRequest(urlString, {
      ...opts,
      headers: { Range: "bytes=0-0", ...(opts.headers || {}) },
    });
    destroyQuietly(res);
    return {
      status: res.statusCode,
      contentType: res.headers["content-type"] || null,
      contentLength:
        res.headers["content-range"]
          ? parseInt(String(res.headers["content-range"]).split("/")[1], 10) || null
          : parseInt(res.headers["content-length"], 10) || null,
      acceptRanges: res.headers["accept-ranges"] || null,
      finalUrl: res.finalUrl,
    };
  }
}

/** POST JSON (or raw body) with the same SSRF guarantees. Size-capped. */
async function ssrfPost(urlString, body, opts = {}) {
  const {
    headers = {},
    timeout = TIMEOUT_DEFAULT(),
    maxRedirects = MAX_REDIRECTS_DEFAULT(),
    maxBytes = MAX_BYTES_DEFAULT(),
    json = false,
  } = opts;

  let currentUrl = urlString;
  let hop = 0;

  for (;;) {
    const url = await assertPublicHttpUrl(currentUrl);
    const mod = url.protocol === "https:" ? https : http;
    const payload = json ? Buffer.from(JSON.stringify(body)) : body;
    const sendHeaders = {
      "User-Agent": DEFAULT_UA,
      "Content-Length": Buffer.byteLength(payload),
      ...headers,
    };
    if (json && !sendHeaders["Content-Type"]) {
      sendHeaders["Content-Type"] = "application/json";
    }

    const res = await new Promise((resolve, reject) => {
      let settled = false;
      const requestOptions = {
        hostname: url.hostname,
        port: url.port || undefined,
        path: url.pathname + url.search,
        method: "POST",
        headers: sendHeaders,
        lookup: guardedLookup,
      };
      if (proxyAgent) {
        requestOptions.agent = proxyAgent;
      }
      const req = mod.request(
        requestOptions,
        (r) => {
          settled = true;
          resolve(r);
        }
      );
      req.on("error", reject);
      req.setTimeout(timeout, () => {
        req.destroy();
        if (!settled) reject(new AppError(`Request timed out: ${url.host}`, 504));
      });
      req.write(payload);
      req.end();
    });

    const isRedirect =
      res.statusCode >= 300 &&
      res.statusCode < 400 &&
      Boolean(res.headers.location);

    if (!isRedirect) {
      const chunks = [];
      let size = 0;
      await new Promise((resolve, reject2) => {
        res.on("data", (c) => {
          size += c.length;
          if (size > maxBytes) {
            destroyQuietly(res);
            reject2(new AppError("Response exceeds maximum allowed size", 413));
            return;
          }
          chunks.push(c);
        });
        res.on("end", resolve);
        res.on("error", reject2);
      });
      return {
        status: res.statusCode,
        headers: res.headers,
        body: Buffer.concat(chunks),
        finalUrl: currentUrl,
      };
    }

    destroyQuietly(res);
    hop += 1;
    if (hop > maxRedirects) throw new AppError("Too many redirects", 508);
    const next = absoluteRedirect(res.headers.location, currentUrl);
    if (!next || !/^https?:/i.test(next)) {
      throw new AppError("Invalid redirect location", 502);
    }
    currentUrl = next;
  }
}

/** Follow redirects (validated) purely to resolve the final URL. */
async function ssrfResolveUrl(urlString, opts = {}) {
  const res = await ssrfRequest(urlString, opts);
  const finalUrl = res.finalUrl;
  destroyQuietly(res);
  return finalUrl;
}

/**
 * Extract every media URI from an M3U8 playlist (pure function).
 * Ignores comment lines (#EXT...) except #EXT-X-KEY URI= / #EXT-X-MEDIA URI=
 * attributes which are captured too.
 */
function parseM3u8Uris(text) {
  const uris = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("#")) {
      const attrMatch = line.match(/URI="([^"]+)"/g);
      if (attrMatch) {
        for (const m of attrMatch) {
          uris.push(m.slice(5, -1));
        }
      }
      continue;
    }
    uris.push(line);
  }
  return uris;
}

/**
 * Validate that an HLS manifest — and every resource it references
 * (variant playlists, key files, segments) — points at public hosts.
 *
 * The manifest itself is fetched through the SSRF-guarded client; each
 * referenced URI is resolved against it and re-validated. Nested playlists
 * are followed up to `depth` levels deep.
 *
 * Returns nothing; throws AppError on any violation.
 */
async function assertHlsManifestSafe(playlistUrl, opts = {}) {
  const { depth = 2, seen = new Set(), headers = {} } = opts;
  const target = await assertPublicHttpUrl(playlistUrl);
  if (seen.has(target.href)) return;
  seen.add(target.href);

  const text = await ssrfText(target.href, {
    ...opts,
    maxBytes: 4 * 1024 * 1024,
    headers,
  });

  // Media playlists reference hundreds/thousands of segments that share a
  // handful of hosts — validate each UNIQUE URI once and run the checks
  // concurrently instead of serially awaiting every segment.
  const uris = new Set();
  for (const ref of parseM3u8Uris(text)) {
    let abs;
    try {
      abs = new URL(ref, target.href);
    } catch {
      throw new AppError("HLS playlist contains an invalid URI", 502);
    }
    if (!/^https?:$/i.test(abs.protocol)) {
      throw new AppError("HLS playlist references a non-http URI", 502);
    }
    uris.add(abs.href);
  }

  const nestedJobs = [];
  const validations = [...uris].map(async (href) => {
    await assertPublicHttpUrl(href);
    if (/\.m3u8(\?|$)/i.test(new URL(href).pathname + new URL(href).search) && depth > 0) {
      nestedJobs.push(
        assertHlsManifestSafe(href, { ...opts, depth: depth - 1, seen })
      );
    }
  });
  await Promise.all(validations);
  await Promise.all(nestedJobs);
}

module.exports = {
  ssrfRequest,
  ssrfBuffer,
  ssrfToFile,
  ssrfText,
  ssrfHead,
  ssrfPost,
  ssrfResolveUrl,
  parseM3u8Uris,
  assertHlsManifestSafe,
};
