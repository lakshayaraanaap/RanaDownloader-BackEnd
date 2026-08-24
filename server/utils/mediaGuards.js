const { execFile } = require("child_process");
const { promisify } = require("util");
const { AppError } = require("./errorFormatter");
const { ffmpegBin } = require("./ffmpegPath");
const { limits } = require("../config/limits");

const execFileAsync = promisify(execFile);

/**
 * Probe a media file's duration in seconds via ffprobe.
 * Returns null when ffprobe is unavailable or the file can't be parsed
 * (callers should degrade gracefully rather than fail the download).
 */
async function probeDurationSeconds(filePath) {
  try {
    const ffprobe = ffmpegBin("ffprobe");
    const { stdout } = await execFileAsync(
      ffprobe,
      ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", filePath],
      { timeout: 20000 }
    );
    const value = parseFloat(String(stdout).trim());
    return Number.isFinite(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

/**
 * Hard cap on media length. Throws 413 when the file exceeds the configured
 * MAX_MEDIA_DURATION_SECONDS. No-op when ffprobe cannot determine duration.
 */
async function assertMediaDurationWithinLimit(filePath) {
  const seconds = await probeDurationSeconds(filePath);
  if (seconds === null) return null;
  if (seconds > limits.maxMediaDurationSeconds) {
    throw new AppError(
      `Media duration (${Math.round(seconds)}s) exceeds the maximum allowed (${limits.maxMediaDurationSeconds}s)`,
      413
    );
  }
  return seconds;
}

/**
 * Parse a display duration string ("m:ss", "h:mm:ss") into seconds.
 * Returns null for anything unparseable ("LIVE", null, ...).
 */
function parseDurationString(str) {
  if (!str || typeof str !== "string") return null;
  const parts = str.trim().split(":").map((p) => parseInt(p, 10));
  if (parts.some((p) => !Number.isFinite(p)) || parts.length < 2 || parts.length > 3) {
    return null;
  }
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/**
 * Cap enforced at analyze time so users learn about over-long media before
 * starting a download.
 */
function assertAnalyzedDurationWithinLimit(durationDisplay) {
  const seconds = parseDurationString(durationDisplay);
  if (seconds === null) return;
  if (seconds > limits.maxMediaDurationSeconds) {
    throw new AppError(
      `Media duration (${Math.round(seconds)}s) exceeds the maximum allowed (${limits.maxMediaDurationSeconds}s)`,
      413
    );
  }
}

module.exports = {
  probeDurationSeconds,
  assertMediaDurationWithinLimit,
  parseDurationString,
  assertAnalyzedDurationWithinLimit,
};
