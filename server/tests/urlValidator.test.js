const { test, describe } = require("node:test");
const assert = require("node:assert");
const { isValidUrl, detectPlatform, getPlatformName } = require("../utils/urlValidator");

describe("isValidUrl", () => {
  test("accepts http and https URLs", () => {
    assert.strictEqual(isValidUrl("http://example.com/video"), true);
    assert.strictEqual(isValidUrl("https://youtube.com/watch?v=abc"), true);
  });

  test("rejects non-http protocols and garbage", () => {
    assert.strictEqual(isValidUrl("ftp://example.com"), false);
    assert.strictEqual(isValidUrl("javascript:alert(1)"), false);
    assert.strictEqual(isValidUrl("not a url"), false);
    assert.strictEqual(isValidUrl(""), false);
    assert.strictEqual(isValidUrl(null), false);
    assert.strictEqual(isValidUrl(undefined), false);
  });
});

describe("detectPlatform", () => {
  const cases = [
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "YOUTUBE"],
    ["https://youtu.be/dQw4w9WgXcQ", "YOUTUBE"],
    ["https://www.instagram.com/p/Cxyz123/", "INSTAGRAM"],
    ["https://x.com/user/status/1234567890", "TWITTER"],
    ["https://twitter.com/user/status/1234567890", "TWITTER"],
    ["https://www.pinterest.com/pin/123456789/", "PINTEREST"],
    ["https://www.reddit.com/r/videos/comments/abc123/title/", "REDDIT"],
    ["https://www.tiktok.com/@user/video/1234567890", "TIKTOK"],
  ];

  for (const [url, expected] of cases) {
    test(`detects ${expected}`, () => {
      assert.strictEqual(detectPlatform(url), expected);
    });
  }

  test("returns null for unsupported or malformed URLs", () => {
    assert.strictEqual(detectPlatform("https://example.com/video"), null);
    assert.strictEqual(detectPlatform("not a url"), null);
  });
});

describe("getPlatformName", () => {
  test("maps platform keys to names", () => {
    assert.strictEqual(getPlatformName("YOUTUBE"), "YouTube");
    assert.strictEqual(getPlatformName("TWITTER"), "Twitter");
  });

  test("returns null for unknown keys", () => {
    assert.strictEqual(getPlatformName("NOPE"), null);
  });
});
