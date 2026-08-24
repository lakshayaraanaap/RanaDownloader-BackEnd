const { AppError } = require("../utils/errorFormatter");
const logger = require("../utils/logger");
const { ssrfBuffer, ssrfHead } = require("../utils/safeHttp");

const PUBLIC_API = "https://public.api.bsky.app";

// https://bsky.app/profile/<handle-or-did>/post/<rkey>
function parsePostUrl(url) {
  const m = url.match(/^https?:\/\/(www\.)?bsky\.app\/profile\/([^/\s]+)\/post\/([A-Za-z0-9.-]+)/i);
  if (!m) return null;
  return { actor: m[2], rkey: m[3] };
}

async function getJson(endpoint, params) {
  const qs = new URLSearchParams(params).toString();
  try {
    const res = await ssrfBuffer(`${PUBLIC_API}${endpoint}?${qs}`, {
      timeout: 25000,
      headers: { Accept: "application/json" },
    });
    if (res.status < 200 || res.status >= 300) {
      throw new AppError(`Bluesky API returned HTTP ${res.status}`, res.status === 400 ? 400 : 502);
    }
    return JSON.parse(res.body.toString("utf8"));
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(`Bluesky API request failed: ${err.message}`, 502);
  }
}

// The profile segment of bsky.app URLs is a handle; AT-URIs want a DID.
async function toAtUri(actor, rkey) {
  let did = actor;
  if (!actor.startsWith("did:")) {
    try {
      const resolved = await getJson("/xrpc/com.atproto.identity.resolveHandle", { handle: actor });
      if (resolved.did) did = resolved.did;
    } catch (err) {
      logger.info(`Bluesky handle resolution failed for ${actor}, using raw actor: ${err.message}`);
    }
  }
  return `at://${did}/app.bsky.feed.post/${rkey}`;
}

// Unwraps recordWithMedia and strips "#view" suffixes so all embed shapes
// (images / video / external) can be handled uniformly.
function unwrapEmbed(embed) {
  if (!embed) return null;
  if (embed.record && embed.media) return embed.media;
  return embed;
}

// Bluesky's CDN serves original blobs whose type isn't in the URL —
// probe Content-Type once so the offered extension matches the bytes.
async function probeExt(url) {
  try {
    const probe = await ssrfHead(url, { timeout: 10000 });
    const ct = String(probe.contentType || "").split(";")[0].trim();
    if (ct === "image/png") return "png";
    if (ct === "image/webp") return "webp";
    if (ct === "image/gif") return "gif";
    if (ct === "image/jpeg") return "jpg";
  } catch {}
  return "jpg";
}

function imageEntry(idx, quality, label, url, thumbUrl, width, height, ext) {
  return {
    itag: `img_${idx}`,
    quality,
    label,
    ext: ext || "jpg",
    size: null,
    contentLength: 0,
    fps: null,
    vcodec: null,
    acodec: null,
    abr: null,
    audio_channels: null,
    type: "image",
    mediaType: "image",
    thumbnail: thumbUrl || url,
    _directUrl: url,
    _largeUrl: url,
    width: width || null,
    height: height || null,
  };
}

function buildImages(embed) {
  const images = [];
  let idx = 0;

  if (embed?.$type?.includes("app.bsky.embed.images") && Array.isArray(embed.images)) {
    embed.images.forEach((img, i) => {
      if (!img.fullsize) return;
      const ar = img.aspectRatio || {};
      images.push(
        imageEntry(idx++, `Image ${i + 1} - Original`, `Image ${i + 1} - Original`, img.fullsize, img.thumb, ar.width, ar.height)
      );
      if (img.thumb) {
        images.push(imageEntry(idx++, `Image ${i + 1} - Preview`, `Image ${i + 1} - Preview`, img.thumb, img.thumb, null, null));
      }
    });
  }

  // External link cards carry a preview image worth offering
  if (embed?.$type?.includes("app.bsky.embed.external") && embed.external?.thumb) {
    images.push(imageEntry(idx++, "Link Preview Image", "Link Preview Image", embed.external.thumb, embed.external.thumb, null, null));
  }

  return images;
}

/**
 * Fetches a Bluesky post via the public AppView API.
 * Returns an analysis-shaped object when the post contains images,
 * or null when it has no image content (caller falls back to yt-dlp for video).
 */
async function getBlueskyInfo(url) {
  const parsed = parsePostUrl(url);
  if (!parsed) throw new AppError("Could not parse this Bluesky post URL", 400);

  const atUri = await toAtUri(parsed.actor, parsed.rkey);
  const thread = await getJson("/xrpc/app.bsky.feed.getPostThread", { uri: atUri });
  const post = thread?.thread?.post;
  if (!post) throw new AppError("Bluesky post not found. It may have been deleted.", 404);

  const embed = unwrapEmbed(post.embed);
  const images = buildImages(embed);
  if (images.length === 0) return null;

  // Resolve real extensions for the unique image URLs in parallel
  const uniqueUrls = [...new Set(images.map((i) => i._directUrl))];
  const probes = await Promise.allSettled(uniqueUrls.map((u) => probeExt(u)));
  const extByUrl = new Map();
  uniqueUrls.forEach((u, i) => {
    if (probes[i].status === "fulfilled") extByUrl.set(u, probes[i].value);
  });
  images.forEach((img) => {
    img.ext = extByUrl.get(img._directUrl) || "jpg";
  });

  const text = (post.record?.text || "").trim();
  const title = text ? (text.length > 80 ? `${text.slice(0, 80)}...` : text) : "Bluesky Post";
  const author = post.author
    ? post.author.displayName
      ? `${post.author.displayName} (@${post.author.handle})`
      : `@${post.author.handle}`
    : null;

  logger.info(`Bluesky post resolved: ${images.length} image entries`);

  return {
    title,
    thumbnail: images[0]?.thumbnail || null,
    duration: null,
    author,
    platform: "Bluesky",
    platformKey: "BLUESKY",
    url,
    formats: [],
    audioFormats: [],
    images,
  };
}

module.exports = { getBlueskyInfo };
