/* global document */
const https = require("https");
const http = require("http");
const fs = require("fs");
const { execFile } = require("child_process");
const { promisify } = require("util");
const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");

const execFileAsync = promisify(execFile);

function formatDuration(seconds) {
  if (!seconds) return null;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const { ffmpegBin } = require("../utils/ffmpegPath");

function isSnapMediaUrl(u) {
  const hostOk = u.includes("sc-cdn.net") || u.includes("sc-prod.net") || u.includes("snapcdn") || u.includes("cdn.snapchat.com") || u.includes("snapchat.com");
  if (!hostOk || u.includes("data:") || u.includes("blob:")) return null;
  if (u.includes(".mp4") || u.includes(".m3u8")) return "video";
  try {
    const pathname = new URL(u).pathname;
    if (/^\/(d|s)\//.test(pathname)) {
      const moKind = moParamKind(u);
      if (moKind) return moKind;
      return "video";
    }
  } catch {}
  if (u.includes(".jpg") || u.includes(".jpeg") || u.includes(".png") || u.includes(".webp") || u.includes("_RS") || u.includes("FMwebp")) return "image";
  if (u.includes("/image/") || u.includes("image_") || u.includes("/snap/") || u.includes("story-media") || u.includes("web-capture")) return "image";
  return null;
}

// Decode the mo= signature param which contains the media kind ("PublicImageStory", "Longform", "SpotlightSharing", ...)
function moParamKind(u) {
  const m = u.match(/mo=([^&]+)/);
  if (!m) return null;
  try {
    const b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    const decoded = Buffer.from(b64, "base64").toString("utf-8");
    if (/ImageStory|PublicImage|StoryMediaImage/i.test(decoded)) return "image";
    if (/Video|Longform|Spotlight|Audio/i.test(decoded)) return "video";
  } catch {}
  return null;
}

function inferHeightFromUrl(u) {
  const m = u.match(/[_-](144|240|360|480|720|1080|1440|2160)[p_]?\.mp4/i) || u.match(/\b(144|240|360|480|720|1080|1440|2160)p\b/i);
  if (m) return parseInt(m[1]);
  const m2 = u.match(/\.(\d{2,4})\./);
  if (m2) {
    const h = parseInt(m2[1]);
    if (h >= 78 && h <= 2160) return h;
  }
  return null;
}

function qualityTier(h) {
  if (h === null) return "normal";
  if (h >= 720) return "original";
  if (h >= 360) return "normal";
  return "low";
}

function decodePreviewImage(u) {
  const m = u.match(/aps\/bolt_web\/([A-Za-z0-9+/=_-]+)\._RS/);
  if (!m) return null;
  try {
    let b64 = m[1].replace(/-/g, "+").replace(/_/g, "/");
    while (b64.length % 4) b64 += "=";
    const decoded = Buffer.from(b64, "base64").toString("utf-8");
    if (decoded.startsWith("http")) return decoded;
  } catch {}
  return null;
}

function isSharingPreview(u) {
  if (u.includes("bolt-gcdn.sc-cdn.net") || u.includes("/w/")) return true;
  try {
    const mo = new URL(u).searchParams.get("mo");
    if (mo) {
      let b64 = mo.replace(/-/g, "+").replace(/_/g, "/");
      while (b64.length % 4) b64 += "=";
      const decoded = Buffer.from(b64, "base64").toString("utf-8");
      if (decoded.includes("SpotlightSharing")) return true;
    }
  } catch {}
  return false;
}

function isSpotlightPage(url) {
  return /\/spotlight\//i.test(url) || /spotlight/i.test(url);
}

// Stable CDN file identifier — the first dot-separated token of the last path
// segment, e.g. "Vi24ilwLuXvAyrpjkxHRA" from ".../bk/Vi24ilwLuXvAyrpjkxHRA.27.IRZXSOY?mo=..."
// or "S8GKOTxMmRGhnJ6SVRdyG" from ".../d/S8GKOTxMmRGhnJ6SVRdyG.1203.ZPHYDXA.m3u8?mo=..."
function mediaBaseName(u) {
  try {
    const pathname = new URL(String(u)).pathname;
    const seg = pathname.split("/").filter(Boolean).pop() || "";
    const m = seg.match(/^([A-Za-z0-9_-]{8,})\./);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

// Rendition/bitrate marker, e.g. 27 / 256 / 1034 from ".../<base>.<n>.IRZXSOY"
function renditionNumber(u) {
  const m = String(u).match(/\/[A-Za-z0-9_-]+\.\d{2,4}\./);
  const n = String(u).match(/\.(\d{2,4})\.[A-Za-z]+(?:\?|$)/);
  return n && m ? parseInt(n[1]) : 0;
}

// Deterministically resolve the EXACT media of a shared snap from the page's
// embedded __NEXT_DATA__ state. Players autoplay into recommended/next snaps,
// so network-sniffing alone downloads the WRONG video — this pins media to the
// snap ID in the requested URL. Handles both link shapes:
//   - spotlight share links: /@user/spotlight/<id>  → spotlightFeed.spotlightStories[]
//   - public profile snaps:  /p/<profileId>/<snapId> → preselectedStory.premiumStory.playerStory.snapList[]
function extractRequestedSnapId(u) {
  const s = String(u || "");
  return s.match(/\/spotlight\/([\w-]+)/)?.[1] || s.match(/\/p\/[\w-]+\/(\d+)/)?.[1] || null;
}

function findStringByKey(obj, keys, depth = 0) {
  if (!obj || typeof obj !== "object" || depth > 6) return null;
  for (const k of Object.keys(obj)) {
    if (keys.includes(k) && typeof obj[k] === "string" && obj[k].trim()) return obj[k].trim();
  }
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    if (v && typeof v === "object") {
      const r = findStringByKey(v, keys, depth + 1);
      if (r) return r;
    }
  }
  return null;
}

async function pinSpotlightMedia(page, rawUrl) {
  let requestedId = null;
  try { requestedId = extractRequestedSnapId(page.url()) || extractRequestedSnapId(rawUrl); } catch {}
  if (!requestedId) requestedId = extractRequestedSnapId(rawUrl);
  if (!requestedId) return null;

  try {
    const ndStr = await page.evaluate(() => {
      const s = document.querySelector("script#__NEXT_DATA__");
      return s ? s.textContent : null;
    });
    if (!ndStr) return null;
    const nd = JSON.parse(ndStr);
    const pageProps = nd?.props?.pageProps || {};

    // --- Spotlight share links ---
    const stories = pageProps.spotlightFeed?.spotlightStories || [];
    for (const st of stories) {
      const ids = [];
      if (st?.story?.storyId?.value) ids.push(st.story.storyId.value);
      for (const sn of (st?.story?.snapList || [])) {
        if (sn?.snapId?.value) ids.push(sn.snapId.value);
      }
      if (!ids.includes(requestedId)) continue;

      const snap = (st.story?.snapList || []).find((item) => item?.snapId?.value === requestedId) || null;
      const vm = st.metadata?.videoMetadata || {};
      const mediaUrl =
        snap?.snapUrls?.mediaUrl ||
        vm.contentUrl ||
        null;
      const thumbnail =
        snap?.snapUrls?.thumbnailUrl ||
        st.story?.thumbnailUrl?.value ||
        vm.thumbnailUrl ||
        null;
      const creator = vm.creator?.personCreator || null;
      return {
        requestedId,
        url: mediaUrl,
        baseUrl: mediaUrl ? mediaBaseName(mediaUrl) : null,
        thumbnail,
        author: creator?.name || creator?.username || null,
        username: creator?.username || null,
        durationSec: snap?.durationMs
          ? Math.round(parseInt(snap.durationMs) / 1000)
          : (vm.durationMs ? Math.round(parseInt(vm.durationMs) / 1000) : null),
        viewCount: vm.viewCount || null,
      };
    }

    // --- Public profile snap pages (/p/<profileId>/<snapId>) ---
    const playerStory = pageProps.preselectedStory?.premiumStory?.playerStory || null;
    const snapList = playerStory?.snapList || [];
    const idx = snapList.findIndex((sn) => sn?.snapId?.value === requestedId);
    if (idx >= 0) {
      const snap = snapList[idx];
      // Story timeline offsets give each snap's duration: start[i+1] - start[i]
      let durationSec = null;
      const startMs = (sn) => parseInt(sn?.intervalStartTimeMs?.value, 10);
      if (Number.isFinite(startMs(snap)) && Number.isFinite(startMs(snapList[idx + 1]))) {
        durationSec = Math.max(1, Math.round((startMs(snapList[idx + 1]) - startMs(snap)) / 1000));
      }
      const mediaUrl = snap?.snapUrls?.mediaUrl || null;
      const thumbnail =
        snap?.snapUrls?.mediaPreviewUrl?.value ||
        playerStory?.thumbnailUrl?.value ||
        null;
      const author = findStringByKey(pageProps, ["displayName", "publisherName", "username", "ownerUsername"]);
      return {
        requestedId,
        url: mediaUrl,
        baseUrl: mediaUrl ? mediaBaseName(mediaUrl) : null,
        thumbnail,
        author,
        username: author,
        durationSec,
        viewCount: null,
      };
    }
  } catch (e) {
    logger.info(`Snapchat: could not pin snap media: ${e.message}`);
  }
  return null;
}

async function getSnapchatInfo(url) {
  const { getBrowser, loadCookiesString } = require("./browser.service");
  const browser = await getBrowser();
  const page = await browser.newPage();

  const mediaByUrl = new Map();
  const dom = { images: [], videos: [], title: "", author: "" };
  let sessionCookies = "";
  let captureOrder = 0;
  let pinned = null;

  // For /stories/<username>/<ids> pages, identify the story context so we can
  // ignore unrelated/recommended media (other users' stories) captured on the same page.
  const storyMatch =
    url.match(/\/stories\/([\w.-]+)(?:\/([^?#]*))?/) ||
    url.match(/story\.snapchat\.com\/s\/([\w.-]+)(?:\/([^?#]*))?/) ||
    url.match(/\/stories\/?$/);
  const storyUser = storyMatch ? (storyMatch[1] || null)?.toLowerCase() : null;
  const storyIds = storyMatch && storyMatch[2]
    ? storyMatch[2].split(/[~/]/).map((s) => s.toLowerCase()).filter((s) => s.length >= 4)
    : [];
  const isStoryPage = Boolean(storyUser);
  const matchesStory = (vUrl) => {
    if (!isStoryPage) return true;
    const lower = vUrl.toLowerCase();
    for (const id of storyIds) {
      if (id.length >= 6 && lower.includes(id)) return true;
    }
    if (storyUser && storyUser.length >= 3 &&
        (lower.includes("/" + storyUser) || lower.includes("u/" + storyUser) || lower.includes("user=" + storyUser))) {
      return true;
    }
    return false;
  };

  const capture = (reqUrl, contentType) => {
    try {
      let kind = isSnapMediaUrl(reqUrl);
      if (contentType && reqUrl.includes("sc-cdn.net")) {
        if (contentType.includes("video/")) kind = "video";
        else if (contentType.includes("image/")) kind = "image";
      }
      if (kind && !mediaByUrl.has(reqUrl)) {
        mediaByUrl.set(reqUrl, { url: reqUrl, kind, contentType, order: ++captureOrder });
      }
    } catch {}
  };

  page.on("response", (res) => capture(res.url(), res.headers()["content-type"] || ""));
  page.on("request", (req) => capture(req.url(), ""));

  try {
    await page.setViewport({ width: 1920, height: 1080 });
    await page.setUserAgent(UA);

    const cookies = loadCookiesString();
    if (cookies && cookies.length > 0) {
      try {
        const domain = new URL(url).hostname;
        const relevant = cookies.filter((c) => domain.includes(c.domain.replace(/^\./, "")));
        if (relevant.length > 0) await page.setCookie(...relevant);
      } catch {}
    }

    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
    try { await page.waitForNetworkIdle({ timeout: 6000, idleTime: 1200 }); } catch {}

    // Pin the EXACT media for spotlight share links before the player
    // autoplays into recommended snaps (which caused wrong-video downloads).
    pinned = await pinSpotlightMedia(page, url);

    // Extract DOM images + title first
    Object.assign(dom, await page.evaluate(() => {
      const result = { images: [], videos: [], title: "", author: "" };
      const titleEl = document.querySelector("title");
      result.title = titleEl ? titleEl.textContent.trim() : "";
      const ogTitle = document.querySelector('meta[property="og:title"]');
      if (ogTitle) result.title = ogTitle.getAttribute("content") || result.title;
      const ogImage = document.querySelector('meta[property="og:image"]');
      if (ogImage) result.images.push(ogImage.getAttribute("content"));
      const seen = new Set();
      document.querySelectorAll("img").forEach((img) => {
        const src = img.src || img.getAttribute("data-src") || "";
        if (src && src.startsWith("http") && !seen.has(src) && (src.includes("sc-cdn.net") || src.includes("sc-prod.net") || src.includes("snapcdn") || src.includes("scontent"))) {
          seen.add(src);
          result.images.push(src);
        }
      });
      document.querySelectorAll("video").forEach((v) => {
        const src = v.src || v.querySelector("source")?.src || v.getAttribute("data-src") || "";
        if (src && src.startsWith("http") && (src.includes("sc-cdn.net") || src.includes("sc-prod.net"))) {
          result.videos.push(src);
        }
      });
      document.querySelectorAll("video source").forEach((s) => {
        const src = s.src || "";
        if (src && src.startsWith("http") && (src.includes("sc-cdn.net") || src.includes("sc-prod.net"))) {
          result.videos.push(src);
        }
      });
      return result;
    }));

    // Click story tiles / watch buttons to trigger media loading
    // (skip on direct story pages — the requested story autoplays on its own;
    // skip when media is already pinned — clicking advances the player)
    for (let i = 0; i < 3 && !isStoryPage && !pinned; i++) {
      try {
        const clicked = await page.evaluate(() => {
          const candidates = [
            ...[...document.querySelectorAll('[role="button"]')],
            ...[...document.querySelectorAll("button")],
            ...[...document.querySelectorAll("a")],
          ].filter((el) => {
            const t = (el.textContent || "").toLowerCase();
            const aria = (el.getAttribute("aria-label") || "").toLowerCase();
            return t.includes("story") || aria.includes("story") || t.includes("watch") || aria.includes("watch") || t.includes("play") || aria.includes("play");
          });
          if (candidates.length === 0) return false;
          const el = candidates[0];
          el.scrollIntoView({ block: "center" });
          el.click();
          return true;
        });
        if (!clicked) break;
        await new Promise((r) => setTimeout(r, 3000));
        try { await page.waitForNetworkIdle({ timeout: 4000, idleTime: 1000 }); } catch {}
      } catch { break; }
    }

    // Also auto-play any <video> elements found (not needed when pinned)
    if (!pinned) try {
      await page.evaluate(() => {
        document.querySelectorAll("video").forEach((v) => { try { v.muted = true; v.play(); } catch {} });
      });
      await new Promise((r) => setTimeout(r, isStoryPage ? 5000 : 3000));
    } catch {}

    // Re-extract video sources after autoplay (the story player populates src lazily)
    if (!pinned) try {
      const lateVideos = await page.evaluate(() => {
        const out = [];
        document.querySelectorAll("video").forEach((v) => {
          const src = v.src || v.querySelector("source")?.src || v.getAttribute("data-src") || "";
          if (src && src.startsWith("http") && !out.includes(src)) out.push(src);
        });
        document.querySelectorAll("video source").forEach((s) => {
          const src = s.src || "";
          if (src && src.startsWith("http") && !out.includes(src)) out.push(src);
        });
        return out;
      });
      for (const v of lateVideos) {
        if (!dom.videos.includes(v)) dom.videos.push(v);
      }
    } catch {}

    // The video currently playing in the story player is the exact snap the
    // user is viewing — give it absolute top priority. The player initializes
    // asynchronously, so poll until a <video> element actually starts playing.
    // (Skipped when the media is pinned — autoplay would move to the NEXT snap
    // and the poll would lock onto the wrong video.)
    let activeUrl = null;
    if (!pinned) {
      const activeStart = Date.now();
      while (Date.now() - activeStart < 15000) {
        try {
          activeUrl = await page.evaluate(() => {
            const videos = [...document.querySelectorAll("video")];
            for (const v of videos) {
              if (v.src && v.src.startsWith("http") && !v.paused && v.currentTime > 0.2) {
                return v.src;
              }
            }
            return null;
          });
        } catch {}
        if (activeUrl) break;
        await new Promise((r) => setTimeout(r, 800));
      }
      if (!activeUrl) {
        // No HTML5 video playing — fall back to the most recently fetched media
        // URL (the player may use a canvas/proprietary renderer).
        try {
          activeUrl = await page.evaluate(() => {
            const vids = [...document.querySelectorAll("video")];
            for (const v of vids) {
              if (v.src && v.src.startsWith("http")) return v.src;
            }
            return null;
          });
        } catch {}
      }
      if (activeUrl) {
        dom.videos = [activeUrl, ...dom.videos.filter((v) => v !== activeUrl)];
      }
    }

    // Capture the session cookies — the CDN media URLs are signed for this
    // exact browser session and reject plain requests without them.
    try {
      const cookies = await page.cookies();
      sessionCookies = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
    } catch {}
  } catch (err) {
    logger.info(`Snapchat page navigation failed: ${err.message}`);
  } finally {
    await page.close();
  }

  // Snapchat CDN URLs carry no extension and cached responses never fire a
  // response event, so pattern-based classification can be wrong (e.g. a JPEG
  // poster labelled "256p MP4"). Probe any media URL whose content-type was
  // not observed and re-classify it by the actual Content-Type header.
  const probeContentType = (u) => new Promise((resolve) => {
    try {
      const parsed = new URL(u);
      const mod = parsed.protocol === "https:" ? https : http;
      const req = mod.get({
        hostname: parsed.hostname,
        path: parsed.pathname + parsed.search,
        headers: {
          Range: "bytes=0-1",
          "User-Agent": UA,
          Referer: "https://www.snapchat.com/",
          ...(sessionCookies ? { Cookie: sessionCookies } : {}),
        },
      }, (res) => {
        const ct = (res.headers["content-type"] || "").toLowerCase();
        res.destroy();
        resolve(ct);
      });
      req.on("error", () => resolve(""));
      req.setTimeout(10000, () => { req.destroy(); resolve(""); });
    } catch { resolve(""); }
  });
  const entries = [...mediaByUrl.values()];
  await Promise.all(entries.map(async (m) => {
    let ct = (m.contentType || "").toLowerCase();
    if (!ct && m.kind === "video") ct = await probeContentType(m.url);
    if (!ct) return;
    if (ct.includes("image/")) m.kind = "image";
    else if (ct.includes("audio/") && !ct.includes("mpegurl")) m.kind = "audio";
    else if (ct.includes("video/") || ct.includes("mpegurl")) m.kind = "video";
  }));

  // Build results — videos actually rendered in the story player (DOM) have top
  // priority; network-captured media is only a fallback so unrelated
  // recommendation/preview videos don't win. On /stories/ pages, media that
  // doesn't match the requested story (username / snap id) is skipped entirely.
  const videos = [];
  const images = [];
  const addVideo = (v) => { if (!videos.includes(v)) videos.push(v); };

  if (pinned && pinned.url) {
    // DETERMINISTIC PATH (spotlight share links): only media whose CDN file
    // identifier matches the requested snap is accepted — recommendations,
    // sharing previews and other users' snaps can never leak in.
    const matching = [...mediaByUrl.values()]
      .filter((m) => m.kind === "video" && pinned.baseUrl && mediaBaseName(m.url) === pinned.baseUrl)
      .map((m) => m.url)
      .sort((a, b) => renditionNumber(b) - renditionNumber(a));
    for (const v of matching) addVideo(v);
    if (!videos.includes(pinned.url)) addVideo(pinned.url);
    // DOM/network videos of the same snap not caught by base-name (rare)
    for (const vUrl of dom.videos) {
      if (pinned.baseUrl && mediaBaseName(vUrl) === pinned.baseUrl) addVideo(vUrl);
    }
    if (pinned.thumbnail) images.push(pinned.thumbnail);
  } else {
    for (const vUrl of dom.videos) {
      const kind = isSnapMediaUrl(vUrl);
      if (kind === "image") {
        if (!images.includes(vUrl)) images.push(vUrl);
      } else if (matchesStory(vUrl)) {
        addVideo(vUrl);
      }
    }
    // Network-captured media — most-recently-fetched first (the currently
    // displayed snap is fetched last; older fetches are prefetch/recommendations).
    const orderedMedia = [...mediaByUrl.values()].sort((a, b) => (b.order || 0) - (a.order || 0));
    for (const m of orderedMedia) {
      if (m.kind === "video") {
        if (matchesStory(m.url)) addVideo(m.url);
      } else if (m.kind === "audio") {
        continue;
      } else {
        const decoded = decodePreviewImage(m.url);
        const clean = decoded || m.url;
        if (!images.includes(clean)) images.push(clean);
      }
    }

    // Fallback: if nothing matched the story context, accept all captured media
    if (videos.length === 0) {
      for (const m of orderedMedia) {
        if (m.kind === "video") addVideo(m.url);
      }
      for (const vUrl of dom.videos) {
        if (isSnapMediaUrl(vUrl) !== "image") addVideo(vUrl);
      }
    }

    for (const imgUrl of dom.images) {
      if (imgUrl && imgUrl.startsWith("http") && isSnapMediaUrl(imgUrl)) {
        const decoded = decodePreviewImage(imgUrl);
        const clean = decoded || imgUrl;
        if (!images.includes(clean)) images.push(clean);
      }
    }

    // Prefer og:image as thumbnail/first image
    if (dom.images[0] && images.length > 0 && images[0] !== dom.images[0]) {
      const idx = images.indexOf(dom.images[0]);
      if (idx > 0) {
        const [t] = images.splice(idx, 1);
        images.unshift(t);
      }
    }
  }

  const title = pinned
    ? (dom.title || pinned.author || "Snapchat Spotlight")
    : (dom.title || (url.match(/\/\w+\/([\w.-]+)$/) || [])[1] || "Snapchat content");

  logger.info(`Snapchat scrape: storyUser=${storyUser} ids=${storyIds.join(",")} pinned=${pinned ? pinned.requestedId.slice(0, 20) + "..." : "no"} domVideos=${dom.videos.length} networkVideos=${[...mediaByUrl.values()].filter((m) => m.kind === "video").length} matchedVideos=${videos.length}`);

  if (videos.length === 0 && images.length === 0) {
    throw new AppError(
      "No downloadable media found on this Snapchat page.\n\n" +
      "Snapchat content is private by default and can only be downloaded from public profiles/stories.\n" +
      "Make sure the profile has public stories, or try a different Snapchat link.",
      400
    );
  }

  // Videos → formats grouped into quality tiers (original / normal / low).
  // Keep the FIRST-SEEN rendition per tier (active story/spotlight video is
  // first in the list), only upgrading an m3u8 entry to a direct mp4 of the
  // same tier so unrelated higher-res recommendations can't steal the slot.
  // When media is pinned, `videos` is already exact-match + best-rendition
  // ordered, so it is used as-is.
  const tierRank = { original: 0, normal: 1, low: 2 };
  const spotlightPage = isSpotlightPage(url);
  // When pinned, the sharing-preview heuristic must NOT drop the requested
  // snap — legitimate feed media also comes from bolt-gcdn.
  const tierCandidates = pinned ? videos.slice() : videos.filter((v) => !isSharingPreview(v));
  const spotlightOriginals = spotlightPage && !pinned ? tierCandidates.filter((v) => /\/o\//.test(v)) : [];
  const orderedCandidates = !pinned && spotlightPage && spotlightOriginals.length > 0 ? spotlightOriginals : tierCandidates;
  const formatMap = new Map();
  if (pinned) {
    // Pinned URLs are all from the requested snap. CDN URLs often omit height,
    // so tiering by height would collapse the original rendition into one
    // arbitrary "normal" entry and hide the best available stream.
    orderedCandidates.slice(0, 3).forEach((vUrl, idx) => {
      const height = inferHeightFromUrl(vUrl);
      const quality = idx === 0 ? "original" : idx === 1 ? "normal" : "low";
      formatMap.set(quality, { url: vUrl, height, quality });
    });
  } else {
    orderedCandidates.forEach((vUrl) => {
      const height = inferHeightFromUrl(vUrl);
      const quality = qualityTier(height);
      const existing = formatMap.get(quality);
      if (!existing) {
        formatMap.set(quality, { url: vUrl, height, quality });
      } else if (existing.url.includes(".m3u8") && !vUrl.includes(".m3u8")) {
        formatMap.set(quality, { url: vUrl, height, quality });
      }
    });
  }
  const formats = [...formatMap.values()]
    .sort((a, b) => tierRank[a.quality] - tierRank[b.quality])
    .map((f) => ({
      itag: `snap_${f.quality}`,
      quality: f.quality,
      label: f.quality.charAt(0).toUpperCase() + f.quality.slice(1),
      ext: "mp4",
      size: null,
      contentLength: 0,
      fps: null,
      vcodec: null,
      acodec: null,
      abr: null,
      audio_channels: null,
      type: "video",
      mediaType: "video",
      thumbnail: images[0] || null,
      _directUrl: f.url,
      _largeUrl: f.url,
      width: null,
      height: f.height || null,
    }));

  // Cap images (story previews can be numerous) — keep thumbnail + up to 11 more
  const cappedImages = images.slice(0, 12);

  const imageFormats = cappedImages.map((imgUrl, i) => ({
    itag: `img_${i}`,
    quality: i === 0 ? "Thumbnail" : `Image ${i + 1}`,
    label: i === 0 ? "Thumbnail" : `Image ${i + 1}`,
    ext: (imgUrl.match(/\.(jpe?g|png|webp)/i) || [])[1] || "jpg",
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: null,
    acodec: null,
    abr: null,
    audio_channels: null,
    type: "image",
    mediaType: "image",
    thumbnail: imgUrl,
    _directUrl: imgUrl,
    _largeUrl: imgUrl,
    width: null,
    height: null,
  }));

  // Audio: Snapchat story videos are muxed (video+audio) — offer audio extraction from the best video
  const audioFormats = formats.length > 0
    ? [{
        itag: "snap_audio",
        quality: "Audio (from video)",
        label: "Audio (from video)",
        ext: "m4a",
        size: null,
        contentLength: 0,
        fps: null,
        vcodec: "none",
        acodec: "aac",
        abr: null,
        audio_channels: 2,
        type: "audio",
        mediaType: "audio",
        thumbnail: images[0] || null,
        _directUrl: formats[0]._directUrl,
        _largeUrl: formats[0]._directUrl,
        width: null,
        height: null,
      }]
    : [];

  return {
    title,
    thumbnail: images[0] || null,
    duration: pinned && pinned.durationSec ? formatDuration(pinned.durationSec) : null,
    author: (pinned && (pinned.author || pinned.username)) || (url.match(/\/\w+\/([\w.-]+)$/) || [])[1] || null,
    platform: "Snapchat",
    platformKey: "SNAPCHAT",
    url,
    formats,
    audioFormats,
    images: imageFormats,
    _cookies: sessionCookies,
  };
}

function downloadSnapchatFile(fileUrl, outputPath, cookies) {
  return new Promise((resolve, reject) => {
    const doRequest = (reqUrl) => {
      try {
        const u = new URL(reqUrl);
        const mod = u.protocol === "https:" ? https : http;
        const req = mod.get({
          hostname: u.hostname,
          path: u.pathname + u.search,
          headers: {
            "User-Agent": UA,
            Referer: "https://www.snapchat.com/",
            Accept: "*/*",
            ...(cookies ? { Cookie: cookies } : {}),
          },
        }, (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
            res.resume();
            const loc = res.headers.location.startsWith("http")
              ? res.headers.location
              : new URL(res.headers.location, reqUrl).href;
            return doRequest(loc);
          }
          if (res.statusCode < 200 || res.statusCode >= 300) {
            try { fs.unlinkSync(outputPath); } catch {}
            return reject(new AppError(`Failed to download Snapchat media (HTTP ${res.statusCode})`, 500));
          }
          const file = fs.createWriteStream(outputPath);
          res.pipe(file);
          file.on("finish", () => file.close(resolve));
          file.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
        });
        req.on("error", (err) => { try { fs.unlinkSync(outputPath); } catch {} reject(err); });
        req.setTimeout(30000, () => { req.destroy(); try { fs.unlinkSync(outputPath); } catch {} reject(new Error("Snapchat download timeout")); });
      } catch (e) {
        try { fs.unlinkSync(outputPath); } catch {}
        reject(e);
      }
    };
    doRequest(fileUrl);
  });
}

async function downloadSnapchatHls(hlsUrl, outputPath, cookies) {
  const ffmpeg = ffmpegBin("ffmpeg");
  const args = ["-y", "-user_agent", UA, "-i", hlsUrl, "-c", "copy", "-bsf:a", "aac_adtstoasc", outputPath];
  if (cookies) args.splice(1, 0, "-headers", `Cookie: ${cookies}\r\nReferer: https://www.snapchat.com/\r\n`);
  try {
    await execFileAsync(ffmpeg, args, { timeout: 120000 });
  } catch (err) {
    try { fs.unlinkSync(outputPath); } catch {}
    throw new AppError(`Failed to download Snapchat HLS video: ${err.message}`, 500);
  }
}

async function removeSnapchatLogo(inputPath, outputPath) {
  const ffprobe = ffmpegBin("ffprobe");
  const ffmpeg = ffmpegBin("ffmpeg");
  let w, h;
  try {
    const { stdout } = await execFileAsync(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0:s=x", inputPath], { timeout: 30000 });
    const parts = String(stdout).trim().split("x").map((n) => parseInt(n));
    w = parts[0];
    h = parts[1];
  } catch { return false; }
  if (!w || !h) return false;
  // Snapchat's ghost logo sits in the bottom-right corner of story/spotlight videos.
  const boxW = Math.max(60, Math.round(w * 0.22));
  const boxH = Math.max(40, Math.round(h * 0.10));
  const x = Math.max(0, w - boxW - Math.round(w * 0.02));
  const y = Math.max(0, h - boxH - Math.round(h * 0.02));
  const tmp = outputPath + ".tmp.mp4";
  try {
    await execFileAsync(ffmpeg, ["-y", "-i", inputPath, "-vf", `delogo=x=${x}:y=${y}:w=${boxW}:h=${boxH}`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", tmp], { timeout: 300000 });
    fs.renameSync(tmp, outputPath);
    return true;
  } catch {
    try { fs.unlinkSync(tmp); } catch {}
    return false;
  }
}

async function extractSnapchatAudio(videoPath, audioPath) {
  const ffmpeg = ffmpegBin("ffmpeg");
  try {
    await execFileAsync(ffmpeg, ["-y", "-i", videoPath, "-vn", "-acodec", "copy", "-f", "mp4", audioPath], { timeout: 60000 });
  } catch {
    await execFileAsync(ffmpeg, ["-y", "-i", videoPath, "-vn", "-acodec", "aac", "-b:a", "128k", audioPath], { timeout: 60000 });
  }
}

module.exports = { getSnapchatInfo, downloadSnapchatFile, downloadSnapchatHls, extractSnapchatAudio, removeSnapchatLogo };