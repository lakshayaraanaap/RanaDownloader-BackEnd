const { test, describe } = require("node:test");
const assert = require("node:assert");
const userValidator = require("../validators/user.validator");
const downloadValidator = require("../validators/download.validator");

describe("user.validator", () => {
  const validate = userValidator.validateUpdateProfile;

  test("accepts a valid profile update", () => {
    assert.ok(validate({ name: "Rana", email: "rana@example.com" }));
    assert.ok(validate({ name: "Rana" }));
    assert.ok(validate({ email: "rana@example.co.uk" }));
  });

  test("rejects unknown fields", () => {
    assert.ok(!validate({ name: "Rana", role: "admin" }));
    assert.ok(!validate({ __proto__: {}, name: "Rana", password: "x" }));
  });

  test("rejects short names and bad emails", () => {
    assert.ok(!validate({ name: "A" }));
    assert.ok(!validate({ name: "x".repeat(51) }));
    assert.ok(!validate({ email: "not-an-email" }));
  });

  test("requires at least one known field (anyOf)", () => {
    assert.ok(!validate({}));
    // avatar may be explicitly cleared with "" or null
    assert.ok(validate({ avatar: null }));
    assert.ok(validate({ avatar: "" }));
    assert.ok(validate({ avatar: "https://cdn.example.com/a.png" }));
  });
});

describe("download.validator", () => {
  test("POST body requires url and caps cookies size", () => {
    const v = downloadValidator.validateDownloadBody;
    assert.ok(v({ url: "https://x.test/v.mp4" }));
    assert.ok(v({ url: "https://x.test/", cookies: "c".repeat(4096) }));
    assert.ok(!v({ url: "https://x.test/", cookies: "c".repeat(5000) }));
    assert.ok(!v({}), "url required");
    assert.ok(!v({ url: "https://x.test/", extra: true }), "no extra fields");
    assert.ok(!v({ url: "ftp://x.test/f" }), "http(s) only");
    assert.ok(!v({ url: "javascript:alert(1)" }), "no js: scheme");
  });

  test("direct query accepts url or mediaUrl but never cookies", () => {
    const v = downloadValidator.validateDownloadDirectQuery;
    assert.ok(v({ mediaUrl: "https://x.test/a.mp4" }));
    assert.ok(v({ url: "https://x.test/" }));
    assert.ok(!v({}), "one of url/mediaUrl required");
    assert.ok(!v({ url: "https://x.test/", cookies: "sid=1" }), "cookies not allowed on direct");
    assert.ok(!v({ mode: "document" }), "mode enum enforced");
  });

  test("ext/mode/quality constraints", () => {
    const v = downloadValidator.validateDownloadBody;
    assert.ok(v({ url: "https://x.test/", ext: "MP4", quality: "1080p", mode: "video" }));
    assert.ok(!v({ url: "https://x.test/", ext: "../evil" }));
    assert.ok(!v({ url: "https://x.test/", quality: "x".repeat(50) }));
    assert.ok(!v({ url: "https://x.test/", filename: "y".repeat(201) }));
  });
});
