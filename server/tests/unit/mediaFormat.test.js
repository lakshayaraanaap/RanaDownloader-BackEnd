const { test } = require("node:test");
const assert = require("node:assert/strict");
const { formatDuration, normalizeHeight, formatSize, parseFormats } = require("../../utils/mediaFormat");

test("formatDuration formats h/m/s", () => {
  assert.equal(formatDuration(null), null);
  assert.equal(formatDuration(0), null);
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(3661), "1:01:01");
});

test("normalizeHeight snaps to standard tiers within tolerance", () => {
  assert.equal(normalizeHeight(1088), 1080);
  assert.equal(normalizeHeight(720), 720);
  assert.equal(normalizeHeight(500), 500, "non-standard heights pass through as-is");
});

test("formatSize converts bytes", () => {
  assert.equal(formatSize(0), null);
  assert.equal(formatSize(512 * 1024), "512.0 KB");
  assert.equal(formatSize(2 * 1024 * 1024), "2.0 MB");
});

test("parseFormats picks sizes and tiers from yt-dlp-like records", () => {
  const formats = [
    { format_id: "137", ext: "mp4", height: 1080, width: 1920, filesize: 20_000_000, vcodec: "avc1.640028", acodec: "none", protocol: "https", fps: 30 },
    { format_id: "18", ext: "mp4", height: 360, width: 640, filesize: 5_000_000, vcodec: "avc1.42001E", acodec: "mp4a.40.2", protocol: "https", fps: 30 },
    { format_id: "251", ext: "webm", abr: 128, acodec: "opus", audio_ext: "webm", vcodec: "none" },
  ];
  const { videoFormats, audioFormats } = parseFormats(formats, 210);
  const heights = videoFormats.map((f) => f.quality);
  assert.ok(heights.includes("1080p"));
  assert.ok(heights.includes("360p"));
  assert.equal(videoFormats[0].contentLength, 20_000_000);
  assert.ok(audioFormats.length === 1);
  assert.equal(audioFormats[0].abr, 128);
});