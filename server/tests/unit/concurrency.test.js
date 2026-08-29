const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Semaphore } = require("../../utils/concurrency");

test("Semaphore bounds concurrency", async () => {
  const sem = new Semaphore(2);
  let active = 0;
  let peak = 0;
  const tasks = Array.from({ length: 8 }, async () => {
    const release = await sem.acquire();
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    release();
  });
  await Promise.all(tasks);
  assert.ok(peak <= 2);
  assert.equal(active, 0);
});

test("Semaphore.acquire honours a timeout", async () => {
  const sem = new Semaphore(1);
  const a = await sem.acquire();
  await assert.rejects(() => sem.acquire(50), /Server is busy/);
  a();
});