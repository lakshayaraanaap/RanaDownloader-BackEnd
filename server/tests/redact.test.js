const { test, describe } = require("node:test");
const assert = require("node:assert");
const {
  redactUrl,
  redactMessage,
  redactRequestPath,
} = require("../utils/redact");

describe("redact", () => {
  test("redactUrl masks sensitive query params", () => {
    const out = redactUrl("/api/download?token=abc123&expires=999&keep=1");
    assert.ok(out.includes("token=%3Credacted%3E") || out.includes("token=<redacted>"));
    assert.ok(!out.includes("abc123"));
    assert.ok(!out.includes("999"));
    assert.ok(out.includes("keep=1"), "non-sensitive param preserved");
  });

  test("redactUrl is case-insensitive on keys", () => {
    const out = redactUrl("https://x.test/p?Signature=DEADBEEF");
    assert.ok(!out.includes("DEADBEEF"));
  });

  test("redactUrl leaves clean URLs untouched (semantically)", () => {
    const out = redactUrl("https://x.test/video.mp4?a=1&b=2");
    assert.strictEqual(new URL(out).search, "?a=1&b=2");
  });

  test("redactMessage scrubs Cookie headers", () => {
    const out = redactMessage('request sent cookie: sessionid=s%3Axyz.secret; theme=dark');
    assert.ok(out.includes("cookie:<redacted>") || out.includes("cookie: <redacted>"));
    assert.ok(!out.includes("s%3Axyz"));
  });

  test("redactMessage scrubs Bearer tokens and JWTs", () => {
    const jwt =
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const out = redactMessage(`Authorization: Bearer ${jwt} failed`);
    assert.ok(!out.includes(jwt));
    assert.ok(!/eyJ[A-Za-z0-9_-]{8,}\./.test(out));
  });

  test("redactRequestPath uses originalUrl when present", () => {
    assert.strictEqual(
      redactRequestPath({ originalUrl: "/x?api_key=zzz" }),
      "/x?api_key=%3Credacted%3E"
    );
    assert.strictEqual(redactRequestPath({}), "");
    assert.strictEqual(redactRequestPath(null), "");
  });
});
