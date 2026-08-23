/**
 * Pure formatting/parsing helpers shared by the media services.
 */

function formatDuration(seconds) {
  if (!seconds) return null;
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.round(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function normalizeHeight(h) {
  if (!h) return null;
  const standards = [144, 240, 360, 480, 720, 1080, 1440, 2160];
  for (const s of standards) {
    if (Math.abs(h - s) <= 10) return s;
  }
  return h;
}

function formatSize(bytes) {
  if (!bytes) return null;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function parseFormats(allFormats, duration) {
  function inferHeight(f) {
    // Use the smaller dimension so portrait/landscape videos get consistent
    // tier labels (1080x1920 reel = "1080p", 1920x1080 video = "1080p").
    if (f.width && f.height) {
      return Math.min(f.width, f.height);
    }
    if (f.height) return f.height;
    if (f.url) {
      const m = f.url.match(/(\d{3,4})p/);
      if (m) return parseInt(m[1]);
    }
    if (f.format_note) {
      const m = f.format_note.match(/(\d{3,4})p/);
      if (m) return parseInt(m[1]);
    }
    return null;
  }

  function buildFormat(f) {
    const nh = normalizeHeight(inferHeight(f));
    return {
      itag: f.format_id,
      quality: nh ? `${nh}p` : f.format_note || f.format?.split(" ").pop() || "unknown",
      label: nh ? `${nh}p` : f.format_note || f.format?.split(" ").pop() || "unknown",
      ext: f.ext || "mp4",
      size: formatSize(f.filesize || f.filesize_approx),
      contentLength: f.filesize || f.filesize_approx || 0,
      fps: f.fps || null,
      vcodec: f.vcodec,
      acodec: f.acodec,
      abr: f.abr || null,
      audio_channels: f.audio_channels || null,
    };
  }

  function dedupe(formats) {
    const unique = [];
    const seen = new Set();
    for (const f of formats) {
      if (!seen.has(f.quality)) {
        seen.add(f.quality);
        unique.push(f);
      }
    }
    return unique;
  }

  const videoFormats = dedupe(
    allFormats
      .filter((f) => {
        if (f.vcodec && f.vcodec !== "none" && f.vcodec !== "images" && inferHeight(f)) return true;
        if (f.video_ext === "mp4" || (f.ext === "mp4" && f.protocol === "https" && inferHeight(f))) return true;
        return false;
      })
      .map((f) => ({ ...buildFormat(f), type: f.acodec && f.acodec !== "none" ? "video+audio" : "video only" }))
      .sort((a, b) => {
        const hDiff = (parseInt(b.quality) || 0) - (parseInt(a.quality) || 0);
        if (hDiff !== 0) return hDiff;
        const aAvc = a.vcodec && a.vcodec.startsWith("avc") ? 0 : 1;
        const bAvc = b.vcodec && b.vcodec.startsWith("avc") ? 0 : 1;
        return aAvc - bAvc;
      })
  );

  const audioFormats = dedupe(
    allFormats
      .filter((f) => {
        const hasAudio = (f.acodec && f.acodec !== "none") || (f.audio_ext && f.audio_ext !== "none");
        const isVideoOnly = f.vcodec && f.vcodec !== "none" && f.vcodec !== "images";
        return hasAudio && !isVideoOnly;
      })
      .map((f) => ({
        ...buildFormat(f),
        type: "audio",
        quality: f.abr ? `${f.abr}kbps` : (f.audio_ext && f.audio_ext !== "none" ? `Audio (${f.audio_ext})` : f.format_note || "unknown"),
        label: f.abr ? `${f.abr} kbps` : (f.audio_ext && f.audio_ext !== "none" ? `Audio (${f.audio_ext})` : f.format_note || "unknown"),
      }))
      .sort((a, b) => {
        const abrDiff = (b.abr || 0) - (a.abr || 0);
        if (abrDiff !== 0) return abrDiff;
        const aM4a = a.acodec && a.acodec.startsWith("mp4") ? 0 : 1;
        const bM4a = b.acodec && b.acodec.startsWith("mp4") ? 0 : 1;
        return aM4a - bM4a;
      })
  );

  if (audioFormats.length === 0 && videoFormats.length > 0) {
    const muxed = allFormats
      .filter((f) => f.vcodec && f.vcodec !== "none" && f.acodec && f.acodec !== "none" && f.height)
      .sort((a, b) => (b.height || 0) - (a.height || 0));

    const seenHeight = new Set();
    for (const f of muxed) {
      const nh = normalizeHeight(f.height);
      if (!seenHeight.has(nh)) {
        seenHeight.add(nh);
        audioFormats.push({
          itag: f.format_id,
          quality: `${nh}p`,
          label: `Audio from ${nh}p`,
          ext: "mp3",
          size: formatSize(Math.round((f.filesize_approx || 0) * 0.15)),
          contentLength: 0,
          fps: null,
          vcodec: "none",
          acodec: "mp3",
          abr: f.tbr || Math.round(((f.filesize_approx || 0) * 8) / (duration || 210) / 1000) || 128,
          audio_channels: f.audio_channels || 2,
          type: "audio",
        });
      }
    }
  }

  if (videoFormats.length === 0 && audioFormats.length === 0) {
    const fallback = allFormats
      .filter((f) => (f.vcodec && f.vcodec !== "none") || (f.acodec && f.acodec !== "none"))
      .map((f) => buildFormat(f))
      .sort((a, b) => (parseInt(b.quality) || 0) - (parseInt(a.quality) || 0));

    const seenAll = new Set();
    for (const f of fallback) {
      if (!seenAll.has(f.quality)) {
        seenAll.add(f.quality);
        videoFormats.push({ ...f, type: "video+audio" });
      }
    }
  }

  return { videoFormats, audioFormats };
}

module.exports = { formatDuration, normalizeHeight, formatSize, parseFormats };
