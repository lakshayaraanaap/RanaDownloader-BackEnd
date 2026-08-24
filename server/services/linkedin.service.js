const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const { ssrfBuffer, ssrfToFile } = require("../utils/safeHttp");

async function httpGet(url, opts = {}) {
  const { status, body, finalUrl } = await ssrfBuffer(url, {
    timeout: opts.timeout,
    headers: { Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", ...opts.headers },
  });
  return { status, body: body.toString("utf-8"), finalUrl: finalUrl || url, headers: {} };
}

async function resolveShortUrl(url) {
  if (!url.includes("lnkd.in")) return url;
  try {
    const r = await httpGet(url);
    return r.finalUrl || url;
  } catch {}
  return url;
}

function extractImages(html) {
  const images = [];
  const seen = new Set();
  const imgUrls = html.match(/https?:\/\/media\.licdn\.com[^"'\s<>]+/g) || [];
  for (let u of imgUrls) {
    u = u.replace(/&amp;/g, "&");
    const base = u.split("?")[0];
    if (seen.has(base)) continue;
    if (base.includes("profile-displayphoto") || base.includes("profile-avatar")) continue;
    if (!base.includes("feedshare")) continue;
    seen.add(base);
    let origUrl = u;
    if (!origUrl.includes("e=2147483647")) {
      origUrl = origUrl.replace(/[?].*$/, "") + "?e=2147483647&v=beta";
    }
    images.push({
      url: origUrl,
      quality: "Original",
      ext: "jpg",
    });
  }
  return images;
}

function extractVideos(html) {
  const videos = [];

  const videoTagRegex = /<video[^>]+>/gi;
  let match;
  while ((match = videoTagRegex.exec(html)) !== null) {
    const tag = match[0];
    const dsMatch = tag.match(/data-sources=["']([^"']+)["']/);
    if (dsMatch) {
      try {
        const raw = dsMatch[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
        const sources = JSON.parse(raw);
        for (const src of sources) {
          if (src.src) videos.push({ url: src.src, type: src.type || "video/mp4", bitrate: src["data-bitrate"] || null });
        }
      } catch {}
    }
  }

  if (videos.length === 0) {
    const codeBlockRegex = /<code[^>]*style=["'][^"']*display:\s*none[^"']*["'][^>]*>([\s\S]*?)<\/code>/gi;
    while ((match = codeBlockRegex.exec(html)) !== null) {
      const content = match[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      const mp4Urls = content.match(/https?:\/\/[^"'\s<>]+\.mp4[^"'\s<>]*/g) || [];
      for (const url of mp4Urls) videos.push({ url, type: "video/mp4", bitrate: null });
      const streamMatch = content.match(/"playbackStreams"\s*:\s*\[([^\]]+)\]/);
      if (streamMatch) {
        const streamUrls = streamMatch[1].match(/"url"\s*:\s*"([^"]+)"/g) || [];
        for (const s of streamUrls) {
          const u = s.match(/"url"\s*:\s*"([^"]+)"/);
          if (u && u[1]) videos.push({ url: u[1], type: "video/mp4", bitrate: null });
        }
      }
    }
  }

  if (videos.length === 0) {
    const videoUrls = html.match(/https?:\/\/[^"'\s]*(?:video|\.mp4)[^"'\s]*/gi) || [];
    for (const u of videoUrls) {
      if (u.includes("media.licdn.com") && (u.includes("feedshare-video") || u.includes(".mp4"))) {
        videos.push({ url: u.replace(/&amp;/g, "&"), type: "video/mp4", bitrate: null });
      }
    }
  }

  return videos;
}

function extractTitleAuthor(html) {
  const ogTitle = html.match(/property="og:title"\s+content="([^"]+)"/i);
  const ogDesc = html.match(/property="og:description"\s+content="([^"]+)"/i);
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

  let title = "LinkedIn Post";
  if (ogTitle && ogTitle[1] && !ogTitle[1].includes("LinkedIn")) {
    title = ogTitle[1];
  } else if (titleTag) {
    title = titleTag[1];
  }
  title = title.replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
  title = title.split("\n")[0].trim().substring(0, 200);

  let author = null;
  if (ogDesc) {
    const parts = ogDesc[1].split("|");
    author = parts[0].trim().substring(0, 100);
  }

  return { title, author };
}

async function getLinkedInInfo(url) {
  url = await resolveShortUrl(url);
  logger.info(`LinkedIn: fetching ${url}`);

  const r = await httpGet(url);
  if (r.status !== 200) {
    throw new AppError(`LinkedIn returned HTTP ${r.status}. The post may be private or deleted.`, 400);
  }

  const html = r.body;
  const { title, author } = extractTitleAuthor(html);

  const thumbMatch = html.match(/property="og:image"\s+content="([^"]+)"/i) ||
    html.match(/name="twitter:image"\s+content="([^"]+)"/i);
  const thumbnail = thumbMatch ? thumbMatch[1].replace(/&amp;/g, "&") : null;

  const videos = extractVideos(html);
  const images = extractImages(html);

  if (videos.length === 0 && images.length === 0) {
    throw new AppError(
      "No downloadable content found in this LinkedIn post. It may be a text-only post, require authentication, or the content is not publicly available.",
      400
    );
  }

  const formats = videos.map((v, i) => {
    const heightMatch = v.url.match(/(\d{3,4})p/);
    const height = heightMatch ? parseInt(heightMatch[1]) : null;
    const bitrate = v.bitrate ? Math.round(v.bitrate / 1000) : null;
    return {
      itag: `linkedin_v${i}`,
      quality: height ? `${height}p` : `Quality ${i + 1}`,
      label: height ? `${height}p` : `Video ${i + 1}`,
      ext: "mp4",
      format_note: bitrate ? `${bitrate}kbps` : null,
      width: null,
      height,
      fps: null,
      vcodec: "h264",
      acodec: "aac",
      abr: null,
      audio_channels: null,
      tbr: bitrate,
      size: null,
      contentLength: 0,
      type: "video",
      mediaType: "video",
      _directUrl: v.url,
      _largeUrl: v.url,
    };
  }).sort((a, b) => (b.height || 0) - (a.height || 0));

  const imageFormats = images.map((img, i) => ({
    itag: `linkedin_i${i}`,
    quality: img.quality || `Image ${i + 1}`,
    label: img.quality || `Image ${i + 1}`,
    ext: img.ext || "jpg",
    format_note: null,
    width: null,
    height: null,
    fps: null,
    vcodec: null,
    acodec: null,
    abr: null,
    audio_channels: null,
    tbr: null,
    size: null,
    contentLength: 0,
    type: "image",
    mediaType: "image",
    _directUrl: img.url,
    _largeUrl: img.url,
  }));

  return {
    title,
    thumbnail,
    duration: null,
    author,
    platform: "LinkedIn",
    platformKey: "LINKEDIN",
    url,
    formats,
    audioFormats: [],
    images: imageFormats,
  };
}

async function downloadLinkedInFile(fileUrl, outputPath) {
  try {
    await ssrfToFile(fileUrl, outputPath, {
      headers: { Referer: "https://www.linkedin.com/" },
    });
  } catch (err) {
    if (err instanceof AppError && err.message.includes("HTTP")) throw err;
    throw new AppError(
      `Failed to download LinkedIn content${err.statusCode ? ` (HTTP ${err.statusCode})` : ""}`,
      err.statusCode || 500
    );
  }
}

module.exports = { getLinkedInInfo, downloadLinkedInFile };
