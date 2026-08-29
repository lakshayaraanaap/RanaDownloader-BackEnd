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
  // ffmpeg-static ships ONLY the ffmpeg binary (no ffprobe). Using it for
  // ffprobe would return an ffmpeg executable named "ffprobe", which fails at
  // runtime because the binary answers `-version` but has no ffprobe tooling.
  if (name === "ffmpeg") {
    try {
      const staticPath = require("ffmpeg-static");
      if (staticPath) return staticPath;
    } catch {}
  }
  return exe;
}

module.exports = { ffmpegBin };
