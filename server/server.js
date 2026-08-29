const fs = require("fs");
const path = require("path");
const mongoose = require("mongoose");
const app = require("./app");
const env = require("./config/env");
const connectDB = require("./config/db");
const logger = require("./utils/logger");

// Janitor: finished downloads are deleted the moment streaming ends, but a
// crash or abandoned request can orphan a tmp file — sweep them every 15 min.
// Returns the timer so it can be cleared on shutdown.
function startTmpJanitor() {
  const sweep = () => {
    const dir = path.join(__dirname, "uploads");
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch (err) {
      logger.warn(`Failed to read uploads directory for janitor: ${err.message}`);
      return;
    }
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const f of files) {
      if (!/^dl_/.test(f)) continue;
      const p = path.join(dir, f);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
      } catch (err) {
        logger.warn(`Failed to delete old file ${p}: ${err.message}`);
      }
    }
  };
  const timer = setInterval(sweep, 15 * 60 * 1000);
  timer.unref();
  return { timer, sweep };
}

const startServer = async () => {
  try {
    await connectDB();

    // Verify FFmpeg and FFprobe are available on startup
    const { ffmpegBin } = require("./utils/ffmpegPath");
    const { execFile } = require("child_process");
    const { promisify } = require("util");
    const execFileAsync = promisify(execFile);
    const verifyFFmpeg = async () => {
      try {
        await execFileAsync(ffmpegBin("ffmpeg"), ["-version"]);
        await execFileAsync(ffmpegBin("ffprobe"), ["-version"]);
        logger.info("FFmpeg and FFprobe are available");
      } catch (err) {
        logger.error(`FFmpeg or FFprobe not found: ${err.message}. Please ensure they are installed and in PATH, or set FFMPEG_PATH in .env`);
        logger.error("FFmpeg is required for this application to function correctly. Exiting.");
        process.exit(1);
      }
    };
    await verifyFFmpeg();

    const janitor = startTmpJanitor();

    const server = app.listen(env.PORT, () => {
      logger.info(
        `RanaDownloader server running in ${env.NODE_ENV} mode on port ${env.PORT}`
      );
    });

    // A second instance started while this port is held would otherwise die
    // through the generic uncaughtException handler with no useful hint.
    server.on("error", (err) => {
      if (err.code === "EADDRINUSE") {
        logger.error(
          `Port ${env.PORT} is already in use — stop the other instance first (Get-Process node / netstat -ano | findstr :${env.PORT}).`
        );
      } else {
        logger.error(`Server error: ${err.message}`);
      }
      process.exit(1);
    });

    server.timeout = 600000;
    server.keepAliveTimeout = 65000;
    // Node's default headersTimeout (60s) can fire on idle keep-alive
    // connections before keepAliveTimeout — set it above keepAliveTimeout so
    // long-lived sockets are closed by the keep-alive timer instead of a
    // spurious "headers timeout" (Node docs recommend headersTimeout >= keepAliveTimeout).
    server.headersTimeout = 66000;

    let shuttingDown = false;
    const SHUTDOWN_GRACE_MS = 30000;

    // Safety net: if graceful close stalls (a stuck keep-alive or an
    // outbound request that never resolves) we must still exit, otherwise
    // Render waits for the process to die before restarting/redeploying.
    const forceExit = () => {
      logger.error(`Graceful shutdown timed out after ${SHUTDOWN_GRACE_MS / 1000}s — forcing exit`);
      process.exit(1);
    };

    /**
     * Production-grade shutdown:
     * 1. Stop accepting new connections (server.close drains in-flight ones,
     *    so an active download stream finishes rather than being cut off).
     * 2. Clear background timers (tmp janitor).
     * 3. Close the MongoDB connection.
     * 4. Exit 0 on signal, 1 on fatal error — both bounded by a watchdog.
     */
    const shutdown = (reason, exitCode) => {
      if (shuttingDown) return;
      shuttingDown = true;
      logger.info(`Received ${reason} — shutting down gracefully`);

      const finalize = () => {
        clearInterval(janitor.timer);
        janitor.sweep();
        mongoose.connection.close().then(
          () => {
            logger.info("MongoDB connection closed");
            logger.info("Server shut down cleanly");
            process.exit(exitCode);
          },
          (err) => {
            logger.error(`Error closing MongoDB connection: ${err.message}`);
            process.exit(exitCode);
          }
        );
      };

      server.close((err) => {
        if (err) logger.error(`Server close error: ${err.message}`);
        finalize();
      });
      // Render sends SIGTERM then SIGKILLs after a grace window; never hold
      // the process hostage waiting for a misbehaving connection.
      setTimeout(forceExit, SHUTDOWN_GRACE_MS).unref();
    };

    process.on("SIGTERM", () => shutdown("SIGTERM", 0));
    process.on("SIGINT", () => shutdown("SIGINT", 0));

    process.on("unhandledRejection", (err) => {
      logger.error(`Unhandled Rejection: ${err && err.message ? err.message : err}`);
      shutdown("unhandledRejection", 1);
    });

    process.on("uncaughtException", (err) => {
      logger.error(`Uncaught Exception: ${err && err.message ? err.message : err}\n${err && err.stack}`);
      shutdown("uncaughtException", 1);
    });
  } catch (error) {
    logger.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};

startServer();