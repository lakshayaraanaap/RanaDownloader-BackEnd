const fs = require("fs");
const path = require("path");
const { AppError } = require("./errorFormatter");

/**
 * Tracks temporary download files (dl_* prefix) and enforces a disk quota
 * before new server-side downloads start. In-flight downloads reserve their
 * expected size so a burst of large jobs cannot overshoot the quota.
 *
 * All functions accept an explicit directory so they are trivially testable.
 */

// Bytes reserved by in-flight downloads that may not exist on disk yet.
const reservations = new Map(); // token -> bytes
let nextToken = 1;

/** Sum of on-disk dl_* files plus active reservations. */
async function currentUsage(dir) {
  const onDisk = await usageOnDisk(dir);
  let reserved = 0;
  for (const bytes of reservations.values()) reserved += bytes;
  return { onDisk, reserved, total: onDisk + reserved };
}

async function usageOnDisk(dir) {
  let entries;
  try {
    entries = await fs.promises.readdir(dir);
  } catch {
    return 0;
  }
  let total = 0;
  await Promise.all(
    entries
      .filter((name) => name.startsWith("dl_"))
      .map(async (name) => {
        try {
          const stat = await fs.promises.stat(path.join(dir, name));
          if (stat.isFile()) total += stat.size;
        } catch {
          /* file vanished between readdir and stat */
        }
      })
  );
  return total;
}

/**
 * Throws 503 when admitting `additionalBytes` would exceed the quota.
 */
async function assertDiskQuota(dir, quotaBytes, additionalBytes = 0) {
  const { total } = await currentUsage(dir);
  if (total + additionalBytes > quotaBytes) {
    throw new AppError("Server storage is temporarily full, please retry later", 503);
  }
}

/**
 * Reserve `bytes` for an in-flight job. Returns a release() function.
 */
function reserve(bytes) {
  const token = nextToken++;
  reservations.set(token, Math.max(0, bytes));
  let released = false;
  return () => {
    if (released) return;
    released = true;
    reservations.delete(token);
  };
}

module.exports = { currentUsage, assertDiskQuota, reserve, usageOnDisk };
