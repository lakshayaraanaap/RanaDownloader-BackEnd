const { test, describe } = require("node:test");
const assert = require("node:assert");
const { formatDuration, normalizeHeight, formatSize, parseFormats } = require("../utils/mediaFormat");

describe("formatDuration", () => {
  test("formats minutes/seconds", () => {
    assert.strictEqual(formatDuration(65), "1:05");
    assert.strictEqual(formatDuration(9), "0:09");
  });

  test("formats hours", () => {
    assert.strictEqual(formatDuration(3725), "1:02:05");
  });

  test("returns null for falsy input", () => {
    assert.strictEqual(formatDuration(0), null);
    assert.strictEqual(formatDuration(null), null);
  });
});

describe("normalizeHeight", () => {
  test("snaps to the nearest standard tier", () => {
    assert.strictEqual(normalizeHeight(1082), 1080);
    assert.strictEqual(normalizeHeight(724), 720);
  });

  test("passes through non-standard values", () => {
    assert.strictEqual(normalizeHeight(555), 555);
    assert.strictEqual(normalizeHeight(null), null);
  });
});

describe("formatSize", () => {
  test("renders KB, MB and GB", () => {
    assert.ok(formatSize(500 * 1024).endsWith("KB"));
    assert.ok(formatSize(50 * 1024 * 1024).endsWith("MB"));
    assert.ok(formatSize(2 * 1024 * 1024 * 1024).endsWith("GB"));
    assert.strictEqual(formatSize(0), null);
  });
});

describe("parseFormats", () => {
  const formats = [
    { format_id: "v1080", width: 1920, height: 1080, vcodec: "avc1.640028", acodec: "none", ext: "mp4", filesize: 104857600 },
    { format_id: "a128", vcodec: "none", acodec: "mp4a.40.2", abr: 128, ext: "m4a", filesize: 8388608 },
    { format_id: "muxed720", width: 1280, height: 720, vcodec: "avc1.64001f", acodec: "mp4a.40.2", ext: "mp4", filesize_approx: 52428800 },
  ];

  test("separates video-only from audio-only formats", () => {
    const { videoFormats, audioFormats } = parseFormats(formats, 120);
    assert.ok(videoFormats.some((f) => f.quality === "1080p"));
    assert.ok(audioFormats.some((f) => f.itag === "a128"));
  });

  test("video formats sort highest quality first", () => {
    const { videoFormats } = parseFormats(formats, 120);
    assert.strictEqual(videoFormats[0].quality, "1080p");
  });

  test("falls back to muxed entries as pseudo-audio when no pure audio exists", () => {
    const { audioFormats } = parseFormats([formats[0], formats[2]], 120);
    assert.ok(audioFormats.length > 0);
    assert.strictEqual(audioFormats[0].type, "audio");
  });
});
