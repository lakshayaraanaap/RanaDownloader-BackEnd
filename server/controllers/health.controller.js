const fs = require("fs");
const mongoose = require("mongoose");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { ffmpegBin } = require("../utils/ffmpegPath");
const { findChrome } = require("../utils/chromePath");

const execFileAsync = promisify(execFile);

/**
 * GET /ready — deep readiness probe.
 * Unlike /health (liveness), this verifies that MongoDB is reachable and
 * every external binary the media pipeline depends on is present.
 *
 * Dependency checks are cached briefly so load balancers can poll aggressively
 * without spawning a process per request.
 */
const CACHE_TTL_MS = 60 * 1000;
let depCache = null; // { at, ytdlp, ffmpeg, ffprobe, chrome }

async function checkBinary(cmd, args) {
  try {
    const { stdout } = await execFileAsync(cmd, args, { timeout: 10000 });
    return String(stdout).trim().split("\n")[0] || "ok";
  } catch {
    return null;
  }
}

function chromePath() {
  return findChrome();
}

async function checkDependencies() {
  if (depCache && Date.now() - depCache.at < CACHE_TTL_MS) return depCache;

  const [ytdlp, ffmpeg, ffprobe] = await Promise.all([
    checkBinary("yt-dlp", ["--version"]),
    checkBinary(ffmpegBin("ffmpeg"), ["-version"]),
    checkBinary(ffmpegBin("ffprobe"), ["-version"]),
  ]);

  const chrome = chromePath();
  const chromeOk = Boolean(chrome && fs.existsSync(chrome));

  depCache = {
    at: Date.now(),
    ytdlp,
    ffmpeg,
    ffprobe,
    chrome: chromeOk ? "installed" : null,
  };
  return depCache;
}

const readinessHandler = async (req, res) => {
  const mongoUp = mongoose.connection.readyState === 1;
  const deps = await checkDependencies();

  const { commit } = require("../config/buildInfo");
  const { getStatus } = require("../utils/proxyPool");

  let cobalt = "disabled";
  try {
    const { cobaltService } = require("../services/cobalt.service");
    cobalt = cobaltService.isEnabled() ? (await cobaltService.healthCheck() ? "ok" : "down") : "disabled";
  } catch {
    cobalt = "disabled";
  }

  const components = {
    mongodb: mongoUp ? "up" : "down",
    ytdlp: deps.ytdlp || "missing",
    ffmpeg: deps.ffmpeg ? "ok" : "missing",
    ffprobe: deps.ffprobe ? "ok" : "missing",
    chromium: deps.chrome || "missing",
    cobalt,
  };

  const ready = mongoUp && Boolean(deps.ytdlp) && Boolean(deps.ffmpeg);
  res.status(ready ? 200 : 503).json({
    success: ready,
    message: ready ? "Service is ready" : "Service is not ready",
    data: { components, commit, proxyPool: getStatus() },
  });
};

module.exports = { readinessHandler };
