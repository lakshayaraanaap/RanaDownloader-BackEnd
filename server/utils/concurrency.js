const { AppError } = require("./errorFormatter");

/**
 * Simple FIFO counting semaphore used to cap concurrent work
 * (e.g. server-side media downloads).
 */
class Semaphore {
  constructor(max) {
    this.max = Math.max(1, max);
    this.active = 0;
    this.queue = [];
    this.waiters = 0;
  }

  /**
   * Acquire a slot. Resolves with a release() function.
   * Throws a 503 AppError when the caller would wait longer than timeoutMs.
   */
  async acquire(timeoutMs = 30000) {
    if (this.active < this.max) {
      this.active += 1;
      return () => this.release();
    }

    this.waiters += 1;
    try {
      await new Promise((resolve, reject) => {
        const entry = { resolve };
        entry.timer = setTimeout(() => {
          const idx = this.queue.indexOf(entry);
          if (idx !== -1) this.queue.splice(idx, 1);
          reject(new AppError("Server is busy, please retry shortly", 503));
        }, timeoutMs);
        entry.timer.unref?.();
        this.queue.push(entry);
      });
      this.active += 1;
      return () => this.release();
    } finally {
      this.waiters -= 1;
    }
  }

  release() {
    if (this.active === 0) return;
    this.active -= 1;
    const next = this.queue.shift();
    if (next) next.resolve();
  }
}

module.exports = { Semaphore };
