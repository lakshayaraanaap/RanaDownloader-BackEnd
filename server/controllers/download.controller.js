const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");
const mediaService = require("../services/media.service");
const { AppError } = require("../utils/errorFormatter");
const { assertPublicHttpUrl } = require("../utils/ssrfGuard");
const logger = require("../utils/logger");

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

// Temp storage is only used by the rare ffmpeg-merge fallback and is wiped
// immediately after streaming. This sweep removes any orphans left behind
// by crashes/restarts so the uploads folder never accumulates files.
const UPLOADS_DIR = path.join(__dirname, "..", "uploads");
const sweepStaleFiles = () => {
  try {
    if (!fs.existsSync(UPLOADS_DIR)) return;
    const cutoff = Date.now() - 30 * 60 * 1000; // never touch active downloads
    for (const f of fs.readdirSync(UPLOADS_DIR)) {
      if (!f.startsWith("dl_")) continue;
      const p = path.join(UPLOADS_DIR, f);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {}
    }
  } catch {}
};
sweepStaleFiles();
setInterval(sweepStaleFiles, 10 * 60 * 1000).unref();

function sanitizeFilename(name) {
  const clean = String(name || "download")
    .replace(/[\r\n]/g, " ")
    .replace(/[^\w\s.()-]/g, "")
    .trim()
    .slice(0, 120);
  return clean || "download";
}

function setAttachmentHeaders(res, filename, contentType) {
  res.setHeader("Content-Type", contentType || "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`
  );
}

// Pipe a remote CDN file straight to the client — the user's download
// starts immediately instead of waiting for a full server-side fetch.
// Every hop (initial URL + redirects) is SSRF-checked before connecting.
function pipeRemote(res, target) {
  const request = (u, redirects) =>
    new Promise((resolve, reject) => {
      (async () => {
        try {
          await assertPublicHttpUrl(u);
        } catch (e) {
          return reject(e);
        }
        let parsed;
        try {
          parsed = new URL(u);
        } catch (e) {
          return reject(e);
        }
        const mod = parsed.protocol === "https:" ? https : http;
        const req = mod.get(
          {
            hostname: parsed.hostname,
            path: parsed.pathname + parsed.search,
            headers: {
              "User-Agent": UA,
              Accept: "*/*",
              ...(target.referer ? { Referer: target.referer } : {}),
            },
          },
          (r) => {
            if (r.statusCode >= 300 && r.statusCode < 400 && r.headers.location && redirects < 5) {
              r.resume();
              const loc = r.headers.location.startsWith("http")
                ? r.headers.location
                : new URL(r.headers.location, u).href;
              return resolve(request(loc, redirects + 1));
            }
            if (r.statusCode !== 200) {
              r.resume();
              return reject(new AppError(`Failed to fetch media (HTTP ${r.statusCode})`, 502));
            }
            resolve(r);
          }
        );
        req.on("error", reject);
        req.setTimeout(30000, () => {
          req.destroy();
          reject(new Error("upstream timeout"));
        });
      })();
    });

  return request(target.url, 0).then((upstream) => {
    setAttachmentHeaders(res, target.filename, target.mimeType);
    if (upstream.headers["content-length"]) {
      res.setHeader("Content-Length", upstream.headers["content-length"]);
    }
    upstream.pipe(res);
    upstream.on("error", () => {
      logger.error("Upstream stream error during direct pipe");
      res.end();
    });
  });
}

/**
 * Shared logic: downloads media via mediaService then streams the file
 * to the client as an attachment.
 */
const streamDownload = async (params, res) => {
  let filePath = null;
  try {
    const { url, quality, mode, mediaUrl, cookies } = params;
    if (!url) {
      throw new AppError("URL is required", 400);
    }

    const result = await mediaService.getStream(url, quality, mode || "video", { mediaUrl, cookies });
    filePath = result.filePath;
    const { title, format } = result;

    const ext = format.container || "mp4";
    const contentType = format.mimeType || "video/mp4";

    const stat = fs.statSync(filePath);
    const safeName = sanitizeFilename(title) + "." + ext;

    res.setHeader("Content-Type", contentType);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(safeName)}`
    );
    res.setHeader("Content-Length", stat.size);

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);

    // Wipe the temp file the moment streaming ends or the client aborts —
    // nothing is ever kept in server storage.
    const cleanup = () => {
      try { fs.unlinkSync(filePath); } catch {}
    };
    stream.on("close", cleanup);
    res.on("close", cleanup);

    stream.on("error", (err) => {
      logger.error(`Stream error: ${err.message}`);
      cleanup();
      if (!res.headersSent) {
        const msg = "Stream failed: " + err.message;
        res.status(500).json({ success: false, message: msg });
      }
    });
  } catch (error) {
    if (filePath) {
      try { fs.unlinkSync(filePath); } catch {}
    }
    const statusCode = error.statusCode || 500;
    const message = error.message || "Download failed";
    logger.error(`Download failed (${statusCode}): ${message}`);
    if (!res.headersSent) {
      res.status(statusCode).json({ success: false, message });
    }
  }
};

/**
 * POST /api/download
 * Downloads via yt-dlp then streams the file to the client.
 */
const download = async (req, res) => {
  await streamDownload(req.body, res);
};

/**
 * GET /api/download/direct?url=...&mode=video|image|audio&quality=...
 * [&mediaUrl=...&ext=...]
 *
 * Instant direct download: pipes the platform's CDN file straight to the
 * browser as soon as its URL is known — no server-side download first.
 * - mediaUrl given  → pipe immediately (frontend got it from /api/analyze)
 * - otherwise       → resolve the CDN URL, then pipe
 * - if unstreamable (HLS/DASH merge needed) → falls back to getStream
 */
const downloadDirect = async (req, res, _next) => {
  const { url, quality, mode, mediaUrl } = req.query;
  if (!url && !mediaUrl) {
    return res.status(400).json({ success: false, message: "URL is required" });
  }

  // Fastest path: frontend already knows the exact media URL
  if (mediaUrl && /^https?:\/\//.test(mediaUrl)) {
    try {
      const ext = (req.query.ext || "mp4").toLowerCase();
      await pipeRemote(res, {
        url: mediaUrl,
        referer: req.query.referer || null,
        mimeType: req.query.mime || null,
        filename: sanitizeFilename(req.query.filename || "download") + "." + ext,
      });
      return;
    } catch (e) {
      if (res.headersSent) return;
      logger.warn(`mediaUrl pipe failed (${e.message}); resolving via analyze`);
    }
  }

  // Resolve CDN URL via analysis, then pipe instantly.
  // Signed CDN URLs occasionally reject a request — retry with alternate
  // renditions of the same media before falling back to slow processing.
  try {
    const direct = await mediaService.getDirectDownload(url, quality, mode || "video");
    if (direct) {
      const filename = sanitizeFilename(direct.title) + "." + direct.ext;
      const candidates = [direct.url, ...(direct.alternates || [])];
      let lastError = null;
      for (const candidateUrl of candidates) {
        try {
          await pipeRemote(res, { ...direct, url: candidateUrl, filename });
          return;
        } catch (e) {
          if (res.headersSent) return;
          lastError = e;
          logger.warn(`Direct pipe failed for candidate (${e.message}); trying next`);
        }
      }
      if (lastError) {
        throw lastError;
      }
    }
    logger.info("Direct stream unavailable (needs processing); using server-side download");
  } catch (e) {
    if (res.headersSent) return;
    // Definitive user-facing failures (expired links, private posts...) are
    // answered directly — falling back to slow processing cannot fix them.
    if (e instanceof AppError && (e.statusCode || 500) < 500) {
      return res.status(e.statusCode).json({ success: false, message: e.message });
    }
    logger.warn(`Direct resolve failed (${e.message}); falling back to server-side download`);
  }

  // Fallback: original flow (server downloads fully, then re-streams).
  // Note: cookies are intentionally NOT accepted via query string —
  // credentials in URLs leak into logs and browser history.
  await streamDownload({ url, quality, mode }, res);
};

module.exports = { download, downloadDirect };
