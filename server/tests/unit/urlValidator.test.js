const { test } = require("node:test");
const assert = require("node:assert/strict");
const { isValidUrl, detectPlatform, getPlatformName } = require("../../utils/urlValidator");

test("isValidUrl accepts http(s) only", () => {
  assert.equal(isValidUrl("https://youtube.com/watch?v=abc"), true);
  assert.equal(isValidUrl("http://x.com/f/u/status/1"), true);
  assert.equal(isValidUrl("ftp://youtube.com/x"), false);
  assert.equal(isValidUrl("not a url"), false);
  assert.equal(isValidUrl("javascript:alert(1)"), false);
});

test("detectPlatform maps URLs to the right platform key", () => {
  const cases = [
    ["https://www.youtube.com/watch?v=dQw4w9WgXcQ", "YOUTUBE"],
    ["https://youtu.be/dQw4w9WgXcQ", "YOUTUBE"],
    ["https://www.instagram.com/p/Cx123abc/", "INSTAGRAM"],
    ["https://www.instagram.com/reel/Cx123abc/", "INSTAGRAM"],
    ["https://twitter.com/user/status/123456789", "TWITTER"],
    ["https://x.com/user/status/123456789", "TWITTER"],
    ["https://www.facebook.com/watch?v=123456", "FACEBOOK"],
    ["https://fb.watch/abcd/", "FACEBOOK"],
    ["https://www.pinterest.com/pin/123456", "PINTEREST"],
    ["https://pin.it/abc123", "PINTEREST"],
    ["https://www.reddit.com/r/videos/comments/abc123/x/", "REDDIT"],
    ["https://www.tiktok.com/@user/video/1234567", "TIKTOK"],
    ["https://www.vimeo.com/123456", "VIMEO"],
    ["https://www.dailymotion.com/video/x7abcde", "DAILYMOTION"],
    ["https://dai.ly/x7abcde", "DAILYMOTION"],
    ["https://www.twitch.tv/videos/123", "TWITCH"],
    ["https://www.bilibili.com/video/BV1xx411c7mD", "BILIBILI"],
    ["https://vk.com/video-1_2", "VK"],
    ["https://rumble.com/vabcdef1-title.html", "RUMBLE"],
    ["https://bsky.app/profile/user.bsky.social/post/3abc", "BLUESKY"],
    ["https://www.linkedin.com/posts/user_1-1234-abc", "LINKEDIN"],
    ["https://www.threads.net/@user/post/abc123", "THREADS"],
    ["https://www.snapchat.com/spotlight/abc123", "SNAPCHAT"],
    ["https://www.sharechat.com/post/123456", "SHARECHAT"],
    ["https://www.loom.com/share/abc123", "LOOM"],
    ["https://soundcloud.com/user/track-x", "SOUNDCLOUD"],
    ["https://ok.ru/video/12345", "OKRU"],
    ["https://rutube.ru/video/abcdef0123456789abcdef0123456789", "RUTUBE"],
    ["https://streamable.com/abc123", "STREAMABLE"],
    ["https://blog.tumblr.com/post/12345", "TUMBLR"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(detectPlatform(input), expected, input);
  }
});

test("detectPlatform rejects lookalike and internal hosts", () => {
  assert.equal(detectPlatform("https://youtube.com.evil.io/watch", null), null);
  assert.equal(detectPlatform("http://127.0.0.1/youtube/watch", null), null);
  assert.equal(detectPlatform("http://localhost/youtube/watch", null), null);
  assert.equal(detectPlatform("https://notyoutube.com/x", null), null);
  assert.equal(detectPlatform("https://www.youtube.site/x", null), null);
});

test("getPlatformName returns human names", () => {
  assert.equal(getPlatformName("YOUTUBE"), "YouTube");
  assert.equal(getPlatformName("SNAPCHAT"), "Snapchat");
  assert.equal(getPlatformName("NOPE"), null);
});