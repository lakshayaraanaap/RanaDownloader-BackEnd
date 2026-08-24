const { test, describe } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.NODE_ENV = "test";
process.env.SSRF_ALLOW_LOOPBACK = "1";

const { Semaphore } = require("../utils/concurrency");
const tempDisk = require("../utils/tempDisk");
const { limits } = require("../config/limits");
const { AppError } = require("../utils/errorFormatter");

describe("Semaphore", () => {
  test("caps concurrent holders and is FIFO", async () => {
    const sem = new Semaphore(2);
    const order = [];

    const r1 = await sem.acquire(100);
    const r2 = await sem.acquire(100);
    assert.strictEqual(sem.active, 2);

    const p3 = sem.acquire(1000).then((r) => {
      order.push("third");
      return r;
    });
    const p4 = sem.acquire(1000).then((r) => {
      order.push("fourth");
      return r;
    });

    await new Promise((r) => setTimeout(r, 10));
    assert.strictEqual(sem.active, 2, "waiters stay queued");

    r1();
    await new Promise((r) => setTimeout(r, 5));
    r2();
    await Promise.all([p3, p4]);

    assert.deepStrictEqual(order, ["third", "fourth"]);
  });

  test("times out with a 503 when the queue does not drain", async () => {
    const sem = new Semaphore(1);
    const release = await sem.acquire(50);
    await assert.rejects(
      () => sem.acquire(20),
      (err) => err instanceof AppError && err.statusCode === 503
    );
    release();
  });
});

describe("tempDisk", () => {
  test("assertDiskQuota throws 503 when on-disk usage exceeds quota", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmpdisk-"));
    fs.writeFileSync(path.join(dir, "dl_big.bin"), Buffer.alloc(150));
    fs.writeFileSync(path.join(dir, "not-tracked.txt"), Buffer.alloc(1000));

    // 150 used of 200 quota -> 190 fits
    await tempDisk.assertDiskQuota(dir, 200, 40);
    // 150 + 60 > 200 -> rejected
    await assert.rejects(
      () => tempDisk.assertDiskQuota(dir, 200, 60),
      (err) => err instanceof AppError && err.statusCode === 503
    );
    // Non-dl_ files are ignored (150 + 400 <= 600; would fail if the
    // untracked 1000-byte file were counted)
    await tempDisk.assertDiskQuota(dir, 600, 400);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("reserve() accounts bytes until released", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tmpdisk-"));
    fs.writeFileSync(path.join(dir, "dl_a.bin"), Buffer.alloc(50));

    const before = await tempDisk.currentUsage(dir);
    assert.strictEqual(before.onDisk, 50);
    assert.strictEqual(before.reserved, 0);

    const release = tempDisk.reserve(70);
    const during = await tempDisk.currentUsage(dir);
    assert.strictEqual(during.total, 120);

    await assert.rejects(() => tempDisk.assertDiskQuota(dir, 100));
    await tempDisk.assertDiskQuota(dir, 120);

    release();
    release(); // idempotent

    const after = await tempDisk.currentUsage(dir);
    assert.strictEqual(after.total, 50);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("missing directories report zero usage", async () => {
    assert.strictEqual(await tempDisk.usageOnDisk("Z:/definitely/not/here"), 0);
  });
});

describe("limits", () => {
  test("parses env overrides with sane clamps", () => {
    assert.ok(limits.maxRedirects >= 0 && limits.maxRedirects <= 10);
    assert.ok(limits.requestTimeoutMs >= 1000);
    assert.ok(limits.maxDownloadBytes > limits.maxRemoteBytes);
    assert.ok(Number.isFinite(limits.maxMediaDurationSeconds));
  });
});
