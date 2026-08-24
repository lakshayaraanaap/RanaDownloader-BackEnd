const { test, describe, before, after } = require("node:test");
const assert = require("node:assert");
const http = require("http");

process.env.NODE_ENV = "test";
process.env.SSRF_ALLOW_LOOPBACK = "1";

const {
  ssrfBuffer,
  ssrfToFile,
  ssrfText,
  parseM3u8Uris,
  assertHlsManifestSafe,
} = require("../utils/safeHttp");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Local fixture servers (loopback allowed only because SSRF_ALLOW_LOOPBACK=1
// and NODE_ENV=test).
const servers = [];

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function urlOf(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

describe("safeHttp", () => {
  before(async () => {
    const bigServer = await startServer((req, res) => {
      res.setHeader("content-type", "text/plain");
      res.end("x".repeat(64 * 1024));
    });
    const loopServer = await startServer((req, res) => {
      res.setHeader("location", `${urlOf(bigServer)}/final`);
      res.statusCode = 302;
      res.end();
    });
    const privateRedirectServer = await startServer((req, res) => {
      res.setHeader("location", "http://169.254.169.254/latest/meta-data/");
      res.statusCode = 302;
      res.end();
    });
    const infiniteLoopServer = await startServer(function handler(req, res) {
      res.setHeader("location", urlOf(this));
      res.statusCode = 302;
      res.end();
    });
    const manifestServer = await startServer((req, res) => {
      if (req.url === "/master.m3u8") {
        res.setHeader("content-type", "application/vnd.apple.mpegurl");
        res.end(
          "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000000\nchunklist.m3u8\n"
        );
      } else if (req.url === "/chunklist.m3u8") {
        res.setHeader("content-type", "application/vnd.apple.mpegurl");
        res.end(
          "#EXTM3U\n#EXTINF:4,\nseg_0.ts\n#EXT-X-KEY:METHOD=AES-128,URI=\"keys/key.bin\"\n#EXTINF:4,\nseg_1.ts\n#EXT-X-ENDLIST\n"
        );
      } else if (req.url === "/evil.m3u8") {
        res.end("#EXTM3U\nhttp://192.168.1.5/seg.ts\n#EXT-X-ENDLIST\n");
      } else {
        res.statusCode = 404;
        res.end();
      }
    });
    servers.push(bigServer, loopServer, privateRedirectServer, infiniteLoopServer, manifestServer);
  });

  after(async () => {
    for (const s of servers) {
      await new Promise((resolve) => s.close(resolve));
    }
  });

  test("ssrfBuffer caps response bytes at maxBytes (413)", async () => {
    const big = servers[0];
    await assert.rejects(
      () =>
        ssrfBuffer(`${urlOf(big)}/data`, {
          maxBytes: 8 * 1024,
        }),
      /exceeds maximum allowed size/
    );
  });

  test("ssrfBuffer succeeds within the cap and reports finalUrl", async () => {
    const big = servers[0];
    const res = await ssrfBuffer(`${urlOf(big)}/data`, { maxBytes: 128 * 1024 });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.body.length, 64 * 1024);
    assert.match(res.finalUrl, /127\.0\.0\.1/);
  });

  test("validated redirect hop is followed", async () => {
    const loop = servers[1];
    const res = await ssrfText(`${urlOf(loop)}/start`, { maxRedirects: 3 });
    // The final body comes from bigServer ("xxx...")
    assert.match(res, /^x+$/);
  });

  test("redirect to a private/metadata IP is blocked", async () => {
    const evil = servers[2];
    await assert.rejects(() => ssrfBuffer(urlOf(evil)), /Blocked media URL host/);
  });

  test("too many redirects yields 508", async () => {
    const loopy = servers[3];
    await assert.rejects(
      () => ssrfBuffer(urlOf(loopy), { maxRedirects: 2 }),
      /Too many redirects/
    );
  });

  test("parseM3u8Uris extracts segment and key URIs", () => {
    const uris = parseM3u8Uris(
      "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nhi.m3u8\n#EXTINF:4,\nseg0.ts\n#EXT-X-KEY:METHOD=AES-128,URI=\"k.bin\"\n"
    );
    assert.deepStrictEqual(uris, ["hi.m3u8", "seg0.ts", "k.bin"]);
  });

  test("assertHlsManifestSafe validates nested playlists + segments + keys", async () => {
    const manifest = servers[4];
    // Should pass: all URIs resolve to the loopback fixture (allowed in tests)
    await assertHlsManifestSafe(`${urlOf(manifest)}/master.m3u8`);
    // Should fail: a referenced URI on a private non-loopback host
    await assert.rejects(
      () => assertHlsManifestSafe(`${urlOf(manifest)}/evil.m3u8`),
      /Blocked media URL host/
    );
  });

  test("ssrfToFile writes the file; cleans up on failure", async () => {
    const big = servers[0];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "safehttp-"));
    const outPath = path.join(tmpDir, "out.bin");

    await ssrfToFile(`${urlOf(big)}/data`, outPath, { maxBytes: 128 * 1024 });
    assert.strictEqual(fs.statSync(outPath).size, 64 * 1024);

    await assert.rejects(
      () => ssrfToFile(`${urlOf(big)}/data`, path.join(tmpDir, "toobig.bin"), { maxBytes: 1024 }),
      /exceeds maximum allowed size/
    );
    assert.strictEqual(fs.existsSync(path.join(tmpDir, "toobig.bin")), false);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
