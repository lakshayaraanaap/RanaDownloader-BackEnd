const fs = require("fs");
const path = require("path");

/**
 * Resolve a usable Chrome/Chromium executable without guessing.
 * Order: PUPPETEER_EXECUTABLE_PATH -> puppeteer's own resolution ->
 * ./bin/chrome (the symlink created by render.yaml's build command).
 * Returns an absolute path that exists on disk, or null.
 */
function findChrome() {
  const candidates = [];
  if (process.env.PUPPETEER_EXECUTABLE_PATH) {
    candidates.push(process.env.PUPPETEER_EXECUTABLE_PATH);
  }
  try {
    const resolved = require("puppeteer").executablePath();
    if (typeof resolved === "string" && resolved) candidates.push(resolved);
  } catch {
    // Puppeteer cannot compute a path (no cache dir, etc.) — fall through.
  }
  candidates.push(path.join(process.cwd(), "bin", "chrome"));

  for (const candidate of candidates) {
    try {
      if (candidate && fs.existsSync(candidate)) return candidate;
    } catch {
      // existsSync can throw on odd input types; treat as unusable.
    }
  }
  return null;
}

module.exports = { findChrome };
