/* global document */
const puppeteer = require("puppeteer");
const { AppError } = require("../utils/errorFormatter");
const { findChrome } = require("../utils/chromePath");
const logger = require("../utils/logger");

let browserInstance = null;
let browserLaunchPromise = null;

// Chrome leaks memory slowly across page open/close cycles — on a long-running
// server the singleton is recycled once it ages out or serves enough scrapes,
// but only while no scrape has a page open.
const BROWSER_MAX_AGE_MS = 2 * 60 * 60 * 1000;
const BROWSER_MAX_USES = 200;
let browserLaunchedAt = 0;
let browserUses = 0;

async function getBrowser() {
  if (browserInstance && browserInstance.connected) {
    const needsRecycle =
      Date.now() - browserLaunchedAt > BROWSER_MAX_AGE_MS ||
      ++browserUses > BROWSER_MAX_USES;
    if (!needsRecycle) return browserInstance;

    let activePages = -1;
    try { activePages = (await browserInstance.pages()).length; } catch {}
    if (activePages === 0) {
      logger.info("Recycling headless browser (age/usage threshold reached)");
      try { await browserInstance.close(); } catch {}
      browserInstance = null;
      browserLaunchPromise = null;
      return getBrowser();
    }
    return browserInstance; // busy — defer recycling to a later call
  }

  if (browserLaunchPromise) {
    return browserLaunchPromise;
  }

  browserLaunchPromise = (async () => {
    logger.info("Launching headless browser...");
    const args = [
      "--disable-dev-shm-usage",
      "--disable-gpu",
      "--disable-features=VizDisplayCompositor",
      "--window-size=1920,1080",
      "--autoplay-policy=no-user-gesture-required",
    ];
    // The Chromium sandbox cannot start as root on Linux CI/docker targets;
    // on Windows and normal Linux users the sandbox stays enabled.
    if (process.platform === "linux") {
      args.unshift("--no-sandbox", "--disable-setuid-sandbox");
    }
    const executablePath = findChrome();
    if (executablePath) {
      logger.info(`Using browser executable: ${executablePath}`);
    } else {
      logger.warn("No browser executable found — letting Puppeteer resolve it.");
    }
    const browser = await puppeteer.launch({
      headless: "new",
      args,
      ...(executablePath ? { executablePath } : {}),
    });

    browser.on("disconnected", () => {
      logger.warn("Headless browser disconnected");
      browserInstance = null;
      browserLaunchPromise = null;
      browserLaunchedAt = 0;
      browserUses = 0;
    });

    browserInstance = browser;
    browserLaunchedAt = Date.now();
    browserUses = 0;
    logger.info("Headless browser launched successfully");
    return browser;
  })();

  try {
    return await browserLaunchPromise;
  } catch (err) {
    browserLaunchPromise = null;
    if (/could not find chrome|failed to launch (the )?browser|no chrome executable/i.test(err.message || "")) {
      throw new AppError(
        "The extraction browser is not installed on this server. The administrator needs to run: npx puppeteer browsers install chrome",
        503
      );
    }
    throw err;
  }
}

async function closeBrowser() {
  if (browserInstance) {
    try { await browserInstance.close(); } catch {}
    browserInstance = null;
  }
  browserLaunchPromise = null;
}

async function scrapeUrl(url, opts = {}) {
  const timeout = opts.timeout || 30000;
  const waitFor = opts.waitFor || "domcontentloaded";

  // Never point the shared browser at internal/loopback targets.
  const { assertPublicHttpUrl } = require("../utils/ssrfGuard");
  await assertPublicHttpUrl(url);

  const browser = await getBrowser();
  const page = await browser.newPage();

  // Capture video URLs from network requests
  const networkVideoUrls = new Set();
  page.on("response", (response) => {
    try {
      const reqUrl = response.url();
      const contentType = response.headers()["content-type"] || "";

      // Direct .mp4 URLs
      if (reqUrl.includes(".mp4") || reqUrl.includes(".m4v")) {
        if (!reqUrl.includes("data:") && reqUrl.startsWith("http")) {
          networkVideoUrls.add(reqUrl);
        }
      }

      // Video content types
      if (contentType.includes("video/") && reqUrl.startsWith("http")) {
        networkVideoUrls.add(reqUrl);
      }

      // Facebook CDN video patterns
      if (reqUrl.includes("fbcdn") && (reqUrl.includes("/v/") || reqUrl.includes(".mp4"))) {
        networkVideoUrls.add(reqUrl);
      }

      // Snapchat CDN media (sc-cdn.net, sc-prod.net, snapcdn)
      if ((reqUrl.includes("sc-cdn.net") || reqUrl.includes("sc-prod.net") || reqUrl.includes("snapcdn") || reqUrl.includes("cdn.snapchat.com"))) {
        if (reqUrl.includes(".mp4") || reqUrl.includes(".m3u8") || reqUrl.includes(".jpg") || reqUrl.includes(".jpeg") || contentType.includes("video/")) {
          if (reqUrl.startsWith("http")) networkVideoUrls.add(reqUrl);
        }
      }
    } catch {}
  });

  // Also capture from request events (pre-response)
  page.on("request", (request) => {
    try {
      const reqUrl = request.url();
      if (reqUrl.includes(".mp4") && reqUrl.startsWith("http")) {
        networkVideoUrls.add(reqUrl);
      }
      if (reqUrl.includes("fbcdn") && (reqUrl.includes("/v/") || reqUrl.includes(".mp4"))) {
        networkVideoUrls.add(reqUrl);
      }
      if ((reqUrl.includes("sc-cdn.net") || reqUrl.includes("sc-prod.net") || reqUrl.includes("snapcdn") || reqUrl.includes("cdn.snapchat.com")) && reqUrl.startsWith("http")) {
        if (reqUrl.includes(".mp4") || reqUrl.includes(".m3u8")) networkVideoUrls.add(reqUrl);
      }
    } catch {}
  });

  try {
    await page.setViewport({ width: 1920, height: 1080 });
    await page.setUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    );

    // Optional authenticated session (e.g. Instagram sessionid from a real
    // login) — set before navigation so the first request already carries it.
    if (Array.isArray(opts.cookies) && opts.cookies.length > 0) {
      try { await page.setCookie(...opts.cookies); } catch {}
    }

    await page.goto(url, { waitUntil: waitFor, timeout });

    // Wait for network to settle + dynamic content
    try {
      await page.waitForNetworkIdle({ timeout: 8000, idleTime: 1000 });
    } catch {
      // Timeout is fine, just continue
    }

    // Extra wait for JS-heavy pages (Facebook/Instagram)
    await new Promise((r) => setTimeout(r, 3000));

    // Try to click any play button to trigger video loading
    try {
      const playBtn = await page.$('[aria-label*="Play"], [aria-label*="play"], [data-testid*="play"], .playButton, [role="button"][aria-label*="play"]');
      if (playBtn) {
        await playBtn.click();
        // Wait for video to start loading
        await new Promise((r) => setTimeout(r, 3000));
        try { await page.waitForNetworkIdle({ timeout: 5000, idleTime: 1000 }); } catch {}
      }
    } catch {}

    // Extract all media URLs from the rendered page
    const media = await page.evaluate(() => {
      const result = { images: [], videos: [], title: "", author: "", thumbnail: "" };

      // Title
      const titleEl = document.querySelector("title");
      result.title = titleEl ? titleEl.textContent.trim() : "";

      // Meta tags - og:video is critical for video URLs
      const ogVideo = document.querySelector('meta[property="og:video"]');
      const ogVideoSecure = document.querySelector('meta[property="og:video:secure_url"]');
      const ogVideoUrl = document.querySelector('meta[property="og:video:url"]');
      for (const m of [ogVideo, ogVideoSecure, ogVideoUrl]) {
        if (m) {
          const v = m.getAttribute("content");
          if (v && v.startsWith("http")) result.videos.push({ url: v, quality: "Default", source: "og:video" });
        }
      }

      const ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage) result.thumbnail = ogImage.getAttribute("content") || "";

      const ogTitle = document.querySelector('meta[property="og:title"]');
      if (ogTitle) result.title = ogTitle.getAttribute("content") || result.title;

      const authorMeta = document.querySelector('meta[property="article:author"]');
      if (authorMeta) result.author = authorMeta.getAttribute("content") || "";

      // All images (fbcdn, scontent, cdninstagram)
      const seenImages = new Set();
      const seenVideoUrls = new Set();
      for (const v of result.videos) seenVideoUrls.add(v.url);

      document.querySelectorAll("img").forEach((img) => {
        const src = img.src || img.getAttribute("data-src") || "";
        if (src && src.startsWith("http") && !src.includes("data:") && !seenImages.has(src)) {
          if (src.includes("fbcdn") || src.includes("scontent") || src.includes("cdninstagram") || src.includes("sc-prod.net") || src.includes("snapcdn") || src.includes("cdn.snapchat.com")) {
            seenImages.add(src);
            result.images.push(src);
          }
        }
      });

      // Meta image (if not a video URL)
      if (result.thumbnail && !seenImages.has(result.thumbnail)) {
        const isVideo = result.thumbnail.includes(".mp4") || seenVideoUrls.has(result.thumbnail);
        if (!isVideo) {
          result.images.unshift(result.thumbnail);
        }
      }

      // All <video> elements
      document.querySelectorAll("video").forEach((video) => {
        const src = video.src || video.querySelector("source")?.src || "";
        if (src && src.startsWith("http") && !seenVideoUrls.has(src)) {
          seenVideoUrls.add(src);
          result.videos.push({ url: src, quality: "Default", source: "video_tag" });
        }
      });

      // Quality-labeled extraction from Facebook JSON data
      const pageSource = document.documentElement.innerHTML;

      const hdSrcMatch = pageSource.match(/"hd_src"\s*:\s*"([^"]+)"/);
      if (hdSrcMatch) {
        const vUrl = hdSrcMatch[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
        if (vUrl.includes("http") && !seenVideoUrls.has(vUrl)) {
          seenVideoUrls.add(vUrl);
          result.videos.unshift({ url: vUrl, quality: "720p", source: "hd_src" });
        }
      }

      const sdSrcMatch = pageSource.match(/"sd_src"\s*:\s*"([^"]+)"/);
      if (sdSrcMatch) {
        const vUrl = sdSrcMatch[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
        if (vUrl.includes("http") && !seenVideoUrls.has(vUrl)) {
          seenVideoUrls.add(vUrl);
          result.videos.push({ url: vUrl, quality: "480p", source: "sd_src" });
        }
      }

      const playableHdMatch = pageSource.match(/"playable_url_quality_hd"\s*:\s*"([^"]+)"/);
      if (playableHdMatch) {
        const vUrl = playableHdMatch[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
        if (vUrl.includes("http") && !seenVideoUrls.has(vUrl)) {
          seenVideoUrls.add(vUrl);
          result.videos.push({ url: vUrl, quality: "720p", source: "playable_url_quality_hd" });
        }
      }

      const playableMatch = pageSource.match(/"playable_url"\s*:\s*"([^"]+)"/);
      if (playableMatch) {
        const vUrl = playableMatch[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
        if (vUrl.includes("http") && !seenVideoUrls.has(vUrl)) {
          seenVideoUrls.add(vUrl);
          result.videos.push({ url: vUrl, quality: "360p", source: "playable_url" });
        }
      }

      // Fallback: any .mp4 in page source
      const videoPatterns = [
        /"video_url"\s*:\s*"([^"]+)"/g,
        /"src"\s*:\s*"(https?:\/\/[^"]*\.mp4[^"]*)"/g,
        /src="(https?:\/\/[^"]*\.mp4[^"]*)"/g,
      ];
      for (const regex of videoPatterns) {
        let m;
        while ((m = regex.exec(pageSource)) !== null) {
          const vUrl = m[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
          if (vUrl.includes("http") && !seenVideoUrls.has(vUrl)) {
            seenVideoUrls.add(vUrl);
            result.videos.push({ url: vUrl, quality: "Low", source: "source_regex" });
          }
        }
      }

      // Look for image URLs in page source
      const imagePatterns = [
        /"display_url"\s*:\s*"([^"]+)"/g,
        /"image"\s*:\s*\{[^}]*"uri"\s*:\s*"([^"]+)"/g,
        /"full_image"\s*:\s*\{[^}]*"uri"\s*:\s*"([^"]+)"/g,
      ];
      for (const regex of imagePatterns) {
        let m;
        while ((m = regex.exec(pageSource)) !== null) {
          const imgUrl = m[1].replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, "");
          if (imgUrl.includes("http") && !seenImages.has(imgUrl)) {
            seenImages.add(imgUrl);
            result.images.push(imgUrl);
          }
        }
      }

      // Extract video_versions arrays (Instagram embeds full .mp4 URLs + heights here)
      // Page source JSON is escaped: \"video_versions\":[{...}]
      const videoVersions = [];
      const vvStartRe = /\\?"video_versions\\?"\s*:/g;
      let vvMatch;
      while ((vvMatch = vvStartRe.exec(pageSource)) !== null) {
        let i = vvMatch.index + vvMatch[0].length;
        while (i < pageSource.length && /\s/.test(pageSource[i])) i++;
        if (pageSource[i] !== "[") continue;
        let depth = 0, inStr = false, esc = false, j = i;
        for (; j < pageSource.length; j++) {
          const ch = pageSource[j];
          if (inStr) {
            if (esc) esc = false;
            else if (ch === "\\") esc = true;
            else if (ch === '"') inStr = false;
          } else {
            if (ch === '"') inStr = true;
            else if (ch === "[") depth++;
            else if (ch === "]") { depth--; if (depth === 0) { j++; break; } }
          }
        }
        const raw = pageSource.substring(i, j);
        try {
          const clean = raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\").replace(/\\\//g, "/");
          const arr = JSON.parse(clean);
          for (const v of arr) {
            if (v && v.url && v.url.includes("http")) {
              videoVersions.push({
                url: v.url.replace(/\\u0026/g, "&").replace(/\\\//g, "/").replace(/\\/g, ""),
                width: v.width || null,
                height: v.height || null,
                type: v.type || null,
              });
            }
          }
        } catch {}
      }
      result.videoVersions = videoVersions;

      return result;
    });

    // Merge network-intercepted video URLs (no quality info, mark as unknown)
    const seenVideoUrls = new Set(media.videos.map((v) => v.url));
    for (const nv of networkVideoUrls) {
      if (!seenVideoUrls.has(nv)) {
        seenVideoUrls.add(nv);
        media.videos.push({ url: nv, quality: "Low", source: "network" });
      }
    }

    logger.info(`Browser scrape: ${media.images.length} images, ${media.videos.length} videos (DOM + ${networkVideoUrls.size} network)`);
    return media;
  } finally {
    await page.close();
  }
}

// Graceful shutdown
process.on("SIGINT", closeBrowser);
process.on("SIGTERM", closeBrowser);

module.exports = { getBrowser, scrapeUrl };
