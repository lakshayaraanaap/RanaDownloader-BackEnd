const path = require("path");
const env = require("../config/env");

/**
 * Resolve ffmpeg/ffprobe binary paths.
 * Prefers env.FFMPEG_PATH (directory containing the binaries); falls back
 * to a bare executable name so the system PATH is used.
 */
function ffmpegBin(name = "ffmpeg") {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  if (env.FFMPEG_PATH) return path.join(env.FFMPEG_PATH, exe);
  try {
    const staticPath = require("ffmpeg-ffprobe-static");
    if (staticPath) {
      if (name === "ffmpeg") return staticPath;
      return path.join(path.dirname(staticPath), exe);
    }
  } catch {}
  return exe;
}

module.exports = { ffmpegBin };
