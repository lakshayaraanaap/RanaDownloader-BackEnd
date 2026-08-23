const { SUPPORTED_PLATFORMS } = require("../config/constants");

/**
 * Validate a URL format.
 */
const isValidUrl = (urlString) => {
  try {
    const url = new URL(urlString);
    return ["http:", "https:"].includes(url.protocol);
  } catch {
    return false;
  }
};

/**
 * Detect which supported platform a URL belongs to.
 * Returns the platform key (e.g. "YOUTUBE") or null.
 */
const detectPlatform = (urlString) => {
  for (const [key, platform] of Object.entries(SUPPORTED_PLATFORMS)) {
    for (const pattern of platform.patterns) {
      if (pattern.test(urlString)) {
        return key;
      }
    }
  }
  return null;
};

/**
 * Get the human-readable platform name from a platform key.
 */
const getPlatformName = (platformKey) => {
  return SUPPORTED_PLATFORMS[platformKey]?.name || null;
};

module.exports = { isValidUrl, detectPlatform, getPlatformName };
