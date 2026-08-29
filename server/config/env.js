require("dotenv").config({ quiet: true });
const fs = require("fs");

const isProduction = process.env.NODE_ENV === "production";

/**
 * Secrets must come from the environment. In production a missing or weak
 * secret is a hard error — the server refuses to start. In development a
 * clearly-labelled throwaway secret keeps local setup frictionless.
 */
function requireSecret(name) {
  const value = process.env[name];
  if (value && value.length >= 32) return value;
  if (isProduction) {
    throw new Error(
      `${name} is missing or too weak (min 32 chars). Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"`
    );
  }
  console.warn(`[env] ${name} not set — using an insecure development-only secret.`);
  return "dev-only-insecure-secret-DO-NOT-USE-IN-PRODUCTION-000000000000";
}

const env = {
  NODE_ENV: process.env.NODE_ENV || "development",
  IS_PRODUCTION: isProduction,
  PORT: parseInt(process.env.PORT, 10) || 5000,

  MONGODB_URI:
    process.env.MONGODB_URI || "mongodb://localhost:27017/ranadownloader",

  JWT_SECRET: requireSecret("JWT_SECRET"),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || "1h",
  JWT_REFRESH_SECRET: requireSecret("JWT_REFRESH_SECRET"),
  JWT_REFRESH_EXPIRES_IN: process.env.JWT_REFRESH_EXPIRES_IN || "7d",

  SMTP_HOST: process.env.SMTP_HOST,
  SMTP_PORT: parseInt(process.env.SMTP_PORT, 10) || 587,
  SMTP_USER: process.env.SMTP_USER,
  SMTP_PASS: process.env.SMTP_PASS,
  EMAIL_FROM: process.env.EMAIL_FROM || "noreply@ranadownloader.com",

  // Public frontend URL used in emails (password reset links).
  APP_URL: process.env.APP_URL || "http://localhost:5173",

  CORS_ORIGIN: process.env.CORS_ORIGIN || "http://localhost:5173,http://localhost:3000",

  RATE_LIMIT_WINDOW_MS: parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 900000,
  RATE_LIMIT_MAX: parseInt(process.env.RATE_LIMIT_MAX, 10) || 100,
  AUTH_RATE_LIMIT_MAX: process.env.AUTH_RATE_LIMIT_MAX,
  CONTACT_RATE_LIMIT_MAX: process.env.CONTACT_RATE_LIMIT_MAX,
  ANALYZE_RATE_LIMIT_MAX: process.env.ANALYZE_RATE_LIMIT_MAX,
  DOWNLOAD_RATE_LIMIT_MAX: process.env.DOWNLOAD_RATE_LIMIT_MAX,

  LOG_LEVEL: process.env.LOG_LEVEL || "info",

  // Set to "1"/"true" when behind a reverse proxy so req.ip reflects
  // X-Forwarded-For and rate limiting keys on real client IPs.
  // On Render this is enabled automatically: Render's edge proxy overwrites
  // X-Forwarded-For with the real client IP, so trusting one hop is safe and
  // required for correct client-based rate limiting. On a directly-exposed
  // host (no proxy) keep this OFF — trusting one hop a client can craft lets
  // attackers rotate X-Forwarded-For to reset every rate limiter.
  TRUST_PROXY: /^(1|true|yes)$/i.test(
    process.env.TRUST_PROXY || (process.env.RENDER == null ? "" : "1")
  ),

  // Directory containing ffmpeg/ffprobe binaries. Empty = resolve from PATH.
  FFMPEG_PATH: process.env.FFMPEG_PATH || "",

  // Anti-bot workarounds for datacenter deployments (Render/Railway/etc.).
  // YTDLP_COOKIES_FILE: Netscape-format cookies.txt exported from a logged-in
  //   browser (Render Secret File: /etc/secrets/cookies.txt). Passed to every
  //   yt-dlp call when the file exists.
  // YTDLP_COOKIES: the raw Netscape cookies.txt CONTENTS as an env var — for
  //   platforms without mounted secret files (Hugging Face Spaces secrets).
  //   Materialized to a temp file once at startup.
  // INSTAGRAM_COOKIE: just the "sessionid" value from an logged-in IG session —
  //   injected into Instagram HTTP requests and Puppeteer pages.
  // YTDLP_PROXY: optional "http://user:pass@host:port" routed through --proxy.
  YTDLP_COOKIES_FILE: process.env.YTDLP_COOKIES_FILE || "",
  INSTAGRAM_COOKIE: process.env.INSTAGRAM_COOKIE || "",
  YTDLP_PROXY: process.env.YTDLP_PROXY || "",

  // Cobalt integration (https://github.com/imputnet/cobalt)
  // COBALT_API_URL: Base URL for Cobalt instance (e.g., http://localhost:9000/)
  // COBALT_API_KEY: API key UUID assigned by the instance's keys.json
  // COBALT_TIMEOUT: Request timeout in milliseconds (default: 30000)
  // COBALT_PLATFORMS: Comma-separated list of platforms to route to Cobalt
  // COBALT_VIDEO_QUALITY: Preferred video quality sent to Cobalt (default: 1080)
  // COBALT_FALLBACK_ENABLED: Enable Cobalt as fallback when yt-dlp fails (default: true)
  COBALT_API_URL: process.env.COBALT_API_URL || "",
  COBALT_API_KEY: process.env.COBALT_API_KEY || "",
  COBALT_TIMEOUT: parseInt(process.env.COBALT_TIMEOUT, 10) || 30000,
  COBALT_PLATFORMS:
    process.env.COBALT_PLATFORMS ||
    "youtube,instagram,twitter,facebook,pinterest,reddit,snapchat,tiktok,vimeo,dailymotion,twitch,bilibili,vk,bluesky,loom,newgrounds,okru,rutube,soundcloud,streamable,tumblr",
  COBALT_VIDEO_QUALITY: process.env.COBALT_VIDEO_QUALITY || "1080",
  COBALT_FALLBACK_ENABLED: /^(1|true|yes)$/i.test(process.env.COBALT_FALLBACK_ENABLED || "true"),
};

// Hugging Face Spaces (and similar) expose secrets only as env vars. When the
// raw cookie contents are provided, write them to a temp file yt-dlp accepts.
if (!env.YTDLP_COOKIES_FILE && process.env.YTDLP_COOKIES) {
  try {
    const os = require("os");
    const cookiesPath = `${os.tmpdir()}/ytdlp-cookies-${process.pid}.txt`;
    fs.writeFileSync(cookiesPath, process.env.YTDLP_COOKIES, { mode: 0o600 });
    env.YTDLP_COOKIES_FILE = cookiesPath;
  } catch (err) {
    console.warn(`[env] Could not materialize YTDLP_COOKIES to a file: ${err.message}`);
  }
}

module.exports = env;
