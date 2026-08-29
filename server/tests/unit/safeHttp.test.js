const { test } = require("node:test");
const assert = require("node:assert/strict");
const { parseM3u8Uris } = require("../../utils/safeHttp");

test("parseM3u8Uris extracts segments and attribute URIs", () => {
  const playlist = [
    "#EXTM3U",
    "#EXT-X-VERSION:3",
    "#EXT-X-KEY:METHOD=AES-128,URI=\"https://cdn.example.com/key.bin\"",
    "#EXTINF:6.006,",
    "https://cdn.example.com/seg1.ts",
    "#EXTINF:6.006,",
    "seg2.ts",
  ].join("\n");
  const uris = parseM3u8Uris(playlist);
  assert.ok(uris.includes("https://cdn.example.com/key.bin"));
  assert.ok(uris.includes("https://cdn.example.com/seg1.ts"));
  assert.ok(uris.includes("seg2.ts"));
  assert.ok(uris.every((u) => !u.startsWith("#")));
});

test("parseM3u8Uris handles EXT-X-MEDIA rendition URIs and comments", () => {
  const playlist = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,URI="audio/en.m3u8"',
    "#EXT-X-PLAYLIST-TYPE:VOD",
    "video.m3u8",
  ].join("\n");
  assert.deepEqual(parseM3u8Uris(playlist), ["audio/en.m3u8", "video.m3u8"]);
});