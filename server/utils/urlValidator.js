const { SUPPORTED_PLATFORMS } = require("../config/constants");
const LRUCache = require("lru-cache").LRUCache;

/**
 * Validate a URL format.
 */
const isValidUrl = (urlString) => {
  try {
    const url = new URL(urlString);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

// Every pattern in SUPPORTED_PLATFORMS is anchored to its site's domain, so
// detection can be a constant-time hostname lookup followed by only that
// platform's regexes — instead of testing all ~40 patterns sequentially.
const PLATFORM_DOMAINS = {
  YOUTUBE: ["youtube.com", "youtu.be"],
  INSTAGRAM: ["instagram.com"],
  TWITTER: ["twitter.com", "x.com"],
  FACEBOOK: ["facebook.com", "fb.watch"],
  PINTEREST: ["pinterest.com", "pin.it"],
  REDDIT: ["reddit.com", "redd.it"],
  LINKEDIN: ["linkedin.com", "lnkd.in"],
  THREADS: ["threads.net", "threads.com"],
  SNAPCHAT: ["snapchat.com"],
  SHARECHAT: ["sharechat.com"],
  TIKTOK: ["tiktok.com"],
  VIMEO: ["vimeo.com"],
  DAILYMOTION: ["dailymotion.com", "dai.ly"],
  TWITCH: ["twitch.tv"],
  BILIBILI: ["bilibili.com", "b23.tv"],
  VK: ["vk.com", "vkvideo.ru", "vk.ru"],
  RUMBLE: ["rumble.com"],
  BLUESKY: ["bsky.app"],
  LOOM: ["loom.com"],
  NEWGROUNDS: ["newgrounds.com"],
  OKRU: ["ok.ru", "odnoklassniki.ru"],
  RUTUBE: ["rutube.ru"],
  SOUNDCLOUD: ["soundcloud.com"],
  STREAMABLE: ["streamable.com"],
  TUMBLR: ["tumblr.com"],
};

// Pre-compile all patterns once at module load.
const compiledPlatformPatterns = {};
for (const key of Object.keys(PLATFORM_DOMAINS)) {
  const platform = SUPPORTED_PLATFORMS[key];
  if (platform?.patterns) {
    compiledPlatformPatterns[key] = platform.patterns.map((p) =>
      p instanceof RegExp ? p : new RegExp(p)
    );
  }
}

// base domain -> candidate platform keys (subdomains resolve up to these)
const hostIndex = new Map();
for (const [key, domains] of Object.entries(PLATFORM_DOMAINS)) {
  if (!compiledPlatformPatterns[key]) continue;
  for (const d of domains) {
    const arr = hostIndex.get(d);
    if (arr) arr.push(key);
    else hostIndex.set(d, [key]);
  }
}

function candidatesForHost(hostname) {
  // new URL() already lowercases the hostname. Walk up parent domains so
  // music.youtube.com / web.snapchat.com etc. hit their base entry while
  // lookalikes (youtube.com.evil.io) never match.
  let host = hostname;
  for (;;) {
    const hit = hostIndex.get(host);
    if (hit) return hit;
    const dot = host.indexOf(".");
    if (dot === -1) return null;
    host = host.slice(dot + 1);
  }
}

// Cache for platform detection results (LRU cache with 2000 entries)
const platformCache = new LRUCache({ max: 2000 });

/**
 * Detect which supported platform a URL belongs to.
 * Returns the platform key (e.g. "YOUTUBE") or null.
 */
const detectPlatform = (urlString) => {
  if (typeof urlString !== "string" || urlString.length > 4096) return null;

  const cached = platformCache.get(urlString);
  if (cached !== undefined) return cached;

  let url;
  try {
    url = new URL(urlString);
  } catch {
    platformCache.set(urlString, null);
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    platformCache.set(urlString, null);
    return null;
  }

  let result = null;
  const candidates = candidatesForHost(url.hostname);
  if (candidates) {
    for (const key of candidates) {
      const patterns = compiledPlatformPatterns[key];
      for (const pattern of patterns) {
        if (pattern.test(urlString)) {
          result = key;
          break;
        }
      }
      if (result) break;
    }
  }

  platformCache.set(urlString, result);
  return result;
};

/**
 * Get the human-readable platform name from a platform key.
 */
const getPlatformName = (platformKey) => {
  return SUPPORTED_PLATFORMS[platformKey]?.name || null;
};

module.exports = { isValidUrl, detectPlatform, getPlatformName };
