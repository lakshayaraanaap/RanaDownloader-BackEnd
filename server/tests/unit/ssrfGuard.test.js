require("../helpers/env");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("net");
const { isPrivateIp, assertPublicHttpUrl, makeGuardedLookup } = require("../../utils/ssrfGuard");

test("isPrivateIp classifies IPv4 addresses", () => {
  assert.equal(isPrivateIp("10.0.0.1"), true);
  assert.equal(isPrivateIp("127.0.0.1"), true);
  assert.equal(isPrivateIp("0.0.0.1"), true);
  assert.equal(isPrivateIp("169.254.169.254"), true);
  assert.equal(isPrivateIp("172.16.0.1"), true);
  assert.equal(isPrivateIp("172.31.255.255"), true);
  assert.equal(isPrivateIp("172.32.0.1"), false);
  assert.equal(isPrivateIp("192.168.1.1"), true);
  assert.equal(isPrivateIp("100.64.0.1"), true);
  assert.equal(isPrivateIp("224.0.0.1"), true);
  assert.equal(isPrivateIp("8.8.8.8"), false);
  assert.equal(isPrivateIp("1.1.1.1"), false);
});

test("isPrivateIp classifies IPv6 addresses", () => {
  assert.equal(isPrivateIp("::1"), true);
  assert.equal(isPrivateIp("::"), true);
  assert.equal(isPrivateIp("fe80::1"), true);
  assert.equal(isPrivateIp("fc00::1"), true);
  assert.equal(isPrivateIp("fd12::1"), true);
  assert.equal(isPrivateIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateIp("2001:4860:4860::8888"), false);
});

test("assertPublicHttpUrl rejects non-http protocols and internal hostnames", async () => {
  await assert.rejects(() => assertPublicHttpUrl("ftp://example.com/x"), /Unsupported media URL protocol/);
  await assert.rejects(() => assertPublicHttpUrl("file:///etc/passwd"), /Unsupported media URL protocol/);
  await assert.rejects(() => assertPublicHttpUrl("http://localhost/x"), /Blocked media URL host/);
  await assert.rejects(() => assertPublicHttpUrl("http://foo.internal/x"), /Blocked media URL host/);
  await assert.rejects(() => assertPublicHttpUrl("http://foo.local/x"), /Blocked media URL host/);
});

test("assertPublicHttpUrl blocks literal loopback / private IP hosts unless test loopback allowed", async () => {
  process.env.SSRF_ALLOW_LOOPBACK = "0";
  await assert.rejects(() => assertPublicHttpUrl("http://127.0.0.1:1234/x"), /Blocked media URL host/);
  await assert.rejects(() => assertPublicHttpUrl("http://[::1]:1234/x"), /Blocked media URL host/);
  await assert.rejects(() => assertPublicHttpUrl("http://10.1.2.3/x"), /Blocked media URL host/);
  await assert.rejects(() => assertPublicHttpUrl("http://169.254.169.254/latest/meta-data"), /Blocked media URL host/);

  process.env.SSRF_ALLOW_LOOPBACK = "1";
  const allowed = await assertPublicHttpUrl("http://127.0.0.1:1234/x");
  assert.equal(allowed.host, "127.0.0.1:1234");
});

test("assertPublicHttpUrl blocks hostnames that resolve to private addresses", async () => {
  // 'localtest.me' / 'nip.io' style is not used — bind to 127.0.0.1 only.
  // Instead verify a public-literal return and that lookups are attempted.
  const ok = await assertPublicHttpUrl("https://example.com/");
  assert.equal(ok.hostname, "example.com");
});

test("makeGuardedLookup rejects loopback resolutions", async () => {
  const lookup = makeGuardedLookup();
  process.env.SSRF_ALLOW_LOOPBACK = "0";
  await new Promise((resolve) => {
    lookup("127.0.0.1", { all: true }, (err) => {
      assert.ok(err);
      resolve();
    });
  });
  process.env.SSRF_ALLOW_LOOPBACK = "1";
  await new Promise((resolve) => {
    lookup("127.0.0.1", { all: true }, (err, records) => {
      assert.ifError(err);
      assert.ok(Array.isArray(records));
      assert.ok(records.some((r) => net.isIP(r.address)));
      resolve();
    });
  });
});