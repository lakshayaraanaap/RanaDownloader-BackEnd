const path = require("path");
const env = require("../config/env");

/**
 * Resolve ffmpeg/ffprobe binary paths.
 * Prefers env.FFMPEG_PATH (directory containing the binaries); falls back
 * to a bare executable name so the system PATH is used.
 */
function ffmpegBin(name = "ffmpeg") {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  return env.FFMPEG_PATH ? path.join(env.FFMPEG_PATH, exe) : exe;
}

module.exports = { ffmpegBin };
