const fs = require("fs");
const path = require("path");
const mediaService = require("../services/media.service");
const { AppError } = require("../utils/errorFormatter");
const { ssrfRequest, assertHlsManifestSafe } = require("../utils/safeHttp");
const { Semaphore } = require("../utils/concurrency");
const { assertDiskQuota } = require("../utils/tempDisk");
const { limits } = require("../config/limits");
const logger = require("../utils/logger");

// Cap on how many heavy server-side downloads run at once, and on how much
// temp disk all of them may occupy.
const downloadSemaphore = new Semaphore(limits.maxConcurrentDownloads);

const UPLOADS_DIR = path.join(__dirname, "..", "uploads");
// Temp storage is only used by the rare ffmpeg-merge fallback and is wiped
// immediately after streaming. This sweep removes any orphans left behind
// by crashes/restarts so the uploads folder never accumulates files.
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
// ssrfRequest validates the initial URL and every redirect hop before
// connecting; the piped stream is aborted when the byte cap is exceeded.
async function pipeRemote(res, target) {
  const isHls = /\.m3u8(\?|$)/i.test(target.url);
  if (isHls) {
    // Playlists can't be piped meaningfully — validate and let the caller's
    // fallback (server-side processing) take over.
    await assertHlsManifestSafe(target.url, {
      timeout: 15000,
      headers: target.referer ? { Referer: target.referer } : {},
    });
    throw new AppError("This media requires server-side processing", 502);
  }

  const upstream = await ssrfRequest(target.url, {
    timeout: limits.requestTimeoutMs,
    headers: {
      Accept: "*/*",
      ...(target.referer ? { Referer: target.referer } : {}),
    },
  });

  if (upstream.statusCode !== 200) {
    upstream.resume();
    throw new AppError(`Failed to fetch media (HTTP ${upstream.statusCode})`, 502);
  }

  setAttachmentHeaders(res, target.filename, target.mimeType);
  if (upstream.headers["content-length"]) {
    const declared = parseInt(upstream.headers["content-length"], 10);
    if (Number.isFinite(declared) && declared > limits.maxDownloadBytes) {
      upstream.destroy();
      throw new AppError("Remote file exceeds maximum allowed size", 413);
    }
    res.setHeader("Content-Length", upstream.headers["content-length"]);
  }

  let received = 0;
  upstream.on("data", (chunk) => {
    received += chunk.length;
    if (received > limits.maxDownloadBytes && !res.writableEnded) {
      logger.error("Direct pipe exceeded the download size cap — aborting");
      upstream.destroy();
      res.destroy();
    }
  });
  upstream.pipe(res);
  upstream.on("error", () => {
    logger.error("Upstream stream error during direct pipe");
    res.end();
  });
}

/**
 * Shared logic: downloads media via mediaService then streams the file
 * to the client as an attachment. Concurrency and temp-disk quotas are
 * enforced so a burst of heavy jobs cannot exhaust the server.
 */
const streamDownload = async (params, res) => {
  let release = null;
  let filePath = null;
  try {
    const { url, quality, mode, mediaUrl, cookies } = params;
    if (!url) {
      throw new AppError("URL is required", 400);
    }

    // Refuse new work when temp storage is already saturated.
    await assertDiskQuota(UPLOADS_DIR, limits.maxTempDiskBytes);

    // Bound how many heavy downloads run simultaneously.
    release = await downloadSemaphore.acquire(60000);

    const result = await mediaService.getStream(url, quality, mode || "video", { mediaUrl, cookies });
    filePath = result.filePath;
    const { title, format } = result;

    const stat = fs.statSync(filePath);
    if (stat.size > limits.maxDownloadBytes) {
      throw new AppError("Downloaded file exceeds maximum allowed size", 413);
    }

    const ext = format.container || "mp4";
    const contentType = format.mimeType || "video/mp4";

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
        res.status(500).json({ success: false, message: "Stream failed" });
      }
    });
  } catch (error) {
    if (filePath) {
      try { fs.unlinkSync(filePath); } catch {}
    }
    const statusCode = error.statusCode || 500;
    const message = error.message || "Download failed";
    logger.error(`Download failed (${statusCode}): ${message}`);
    // Don't expose internal error messages to the client
    const safeMessage = statusCode >= 500 ? "Internal server error" : message;
    if (!res.headersSent) {
      res.status(statusCode).json({ success: false, message: safeMessage });
    }
  } finally {
    if (release) release();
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

  let lastFailure = null;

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
      lastFailure = e;
      logger.warn(`mediaUrl pipe failed (${e.message}); resolving via analyze`);
    }
  }

  // Resolve CDN URL via analysis, then pipe instantly.
  // Signed CDN URLs occasionally reject a request — retry with alternate
  // renditions of the same media before falling back to slow processing.
  // Only possible when the caller supplied a page URL to analyze.
  if (url) {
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

      // Fallback: original flow (server downloads fully, then re-streams).
      // Note: cookies are intentionally NOT accepted via query string —
      // credentials in URLs leak into logs and browser history.
      await streamDownload({ url, quality, mode }, res);
    } catch (e) {
      if (res.headersSent) return;
      // Definitive user-facing failures (expired links, private posts...) are
      // answered directly — falling back to slow processing cannot fix them.
      if (e instanceof AppError && (e.statusCode || 500) < 500) {
        return res.status(e.statusCode).json({ success: false, message: e.message });
      }
      logger.warn(`Direct resolve failed (${e.message}); falling back to server-side download`);
      try {
        await streamDownload({ url, quality, mode }, res);
      } catch (fallbackErr) {
        if (!res.headersSent) {
          const fStatus = fallbackErr instanceof AppError ? (fallbackErr.statusCode || 500) : 500;
          res.status(fStatus).json({ success: false, message: fallbackErr.message });
        }
      }
    }
    return;
  }

  // No page URL available — report the real pipe failure instead of letting
  // streamDownload(undefined) produce a misleading "Unsupported platform".
  const failure = lastFailure || new AppError("Could not fetch this media URL", 502);
  const status = failure instanceof AppError && (failure.statusCode || 500) < 500 ? failure.statusCode : 502;
  res.status(status).json({
    success: false,
    message: `Could not fetch this media URL: ${failure.message}`,
  });
};

module.exports = { download, downloadDirect };
