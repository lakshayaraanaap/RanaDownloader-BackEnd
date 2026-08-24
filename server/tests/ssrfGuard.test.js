const { test, describe } = require("node:test");
const assert = require("node:assert");
const { isPrivateIp, assertPublicHttpUrl } = require("../utils/ssrfGuard");

describe("isPrivateIp", () => {
  test("flags private, loopback, link-local and reserved IPv4", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
    ]) {
      assert.strictEqual(isPrivateIp(ip), true, ip);
    }
  });

  test("allows public IPv4", () => {
    for (const ip of ["8.8.8.8", "142.250.185.78", "1.1.1.1"]) {
      assert.strictEqual(isPrivateIp(ip), false, ip);
    }
  });

  test("flags loopback and unique-local IPv6", () => {
    for (const ip of ["::1", "::", "fe80::1", "fc00::1", "fd12:3456::1"]) {
      assert.strictEqual(isPrivateIp(ip), true, ip);
    }
  });
});

describe("assertPublicHttpUrl", () => {
  // Literal public IPs exercise the allow path without needing live DNS.
  test("accepts public http(s) URLs", async () => {
    const url = await assertPublicHttpUrl("https://8.8.8.8/media/video.mp4?sig=abc");
    assert.strictEqual(url.protocol, "https:");
    await assertPublicHttpUrl("http://142.250.185.78/x");
  });

  test("rejects non-http protocols", async () => {
    await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"), /Unsupported media URL protocol/);
    await assert.rejects(() => assertPublicHttpUrl("ftp://example.com/x"), /Unsupported media URL protocol/);
  });

  test("rejects malformed URLs", async () => {
    await assert.rejects(() => assertPublicHttpUrl("not-a-url"), /Invalid media URL/);
  });

  test("rejects localhost and internal hostnames without DNS lookup", async () => {
    await assert.rejects(() => assertPublicHttpUrl("http://localhost:5000/admin"), /Blocked media URL host/);
    await assert.rejects(() => assertPublicHttpUrl("http://service.internal/secret"), /Blocked media URL host/);
    await assert.rejects(() => assertPublicHttpUrl("http://myhost.local/x"), /Blocked media URL host/);
  });

  test("rejects literal private IP hosts", async () => {
    const priorHatch = process.env.SSRF_ALLOW_LOOPBACK;
    delete process.env.SSRF_ALLOW_LOOPBACK;
    try {
      await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/latest/meta-data/"), /Blocked media URL host/);
      await assert.rejects(() => assertPublicHttpUrl("http://192.168.1.50/router"), /Blocked media URL host/);
      await assert.rejects(() => assertPublicHttpUrl("http://[::1]:8080/"), /Blocked media URL host/);
      await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1:5000/admin"), /Blocked media URL host/);
      await assert.rejects(() => assertPublicHttpUrl("http://localhost:9/x"), /Blocked media URL host/, "hostname block holds regardless of hatch");
    } finally {
      if (priorHatch !== undefined) process.env.SSRF_ALLOW_LOOPBACK = priorHatch;
    }
  });

  test("test-only loopback hatch permits literal loopback IPs exclusively", async () => {
    process.env.NODE_ENV = "test";
    process.env.SSRF_ALLOW_LOOPBACK = "1";
    try {
      await assertPublicHttpUrl("http://127.0.0.1:1/fixture");
      await assertPublicHttpUrl("http://[::1]:8080/fixture");
      await assert.rejects(() => assertPublicHttpUrl("http://10.0.0.5/x"), /Blocked media URL host/, "private ranges stay blocked");
      await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/"), /Blocked media URL host/, "metadata IP stays blocked");
    } finally {
      delete process.env.SSRF_ALLOW_LOOPBACK;
    }
  });
});
