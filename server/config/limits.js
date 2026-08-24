require("dotenv").config();

/**
 * Central resource limits for every media / network path.
 * All values are overridable via environment variables.
 */
const MB = 1024 * 1024;
const GB = 1024 * MB;

const limits = {
  // Per-request HTTP caps (used by utils/safeHttp.js)
  maxRedirects: int("MAX_REDIRECTS", 5, 0, 10),
  requestTimeoutMs: int("REQUEST_TIMEOUT_MS", 30000, 1000, 120000),
  maxRemoteBytes: int("MAX_REMOTE_BYTES", 512 * MB, MB, Number.MAX_SAFE_INTEGER),

  // Server-side media download caps
  maxDownloadBytes: int("MAX_DOWNLOAD_BYTES", 3 * GB, MB, Number.MAX_SAFE_INTEGER),
  maxConcurrentDownloads: int("MAX_CONCURRENT_DOWNLOADS", 3, 1, 50),
  maxTempDiskBytes: int("MAX_TEMP_DISK_BYTES", 8 * GB, MB, Number.MAX_SAFE_INTEGER),

  // Media duration cap in seconds (6 hours default)
  maxMediaDurationSeconds: int("MAX_MEDIA_DURATION_SECONDS", 21600, 60, 86400),
};

function int(name, def, min, max) {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return def;
  const value = parseInt(raw, 10);
  if (!Number.isFinite(value)) return def;
  return Math.min(Math.max(value, min), max);
}

module.exports = { limits };
