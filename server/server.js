const fs = require("fs");
const path = require("path");
const app = require("./app");
const env = require("./config/env");
const connectDB = require("./config/db");
const logger = require("./utils/logger");

// Janitor: finished downloads are deleted the moment streaming ends, but a
// crash or abandoned request can orphan a tmp file — sweep them every 15 min.
function startTmpJanitor() {
  setInterval(() => {
    const dir = path.join(__dirname, "uploads");
    let files;
    try {
      files = fs.readdirSync(dir);
    } catch {
      return;
    }
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const f of files) {
      if (!/^dl_/.test(f)) continue;
      const p = path.join(dir, f);
      try {
        if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
      } catch {}
    }
  }, 15 * 60 * 1000).unref();
}

const startServer = async () => {
  try {
    await connectDB();
    startTmpJanitor();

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

    // Safety net: active download streams can hold connections open for
    // minutes; without this a stuck close() would delay the crash-restart
    // (Render auto-restarts only after the process actually exits).
    const forceExit = () => {
      logger.error("Graceful shutdown timed out — forcing exit");
      process.exit(1);
    };

    process.on("unhandledRejection", (err) => {
      logger.error(`Unhandled Rejection: ${err.message}`);
      server.close(() => process.exit(1));
      setTimeout(forceExit, 10000).unref();
    });

    process.on("uncaughtException", (err) => {
      logger.error(`Uncaught Exception: ${err.message}`);
      server.close(() => process.exit(1));
      setTimeout(forceExit, 10000).unref();
    });
  } catch (error) {
    logger.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};

startServer();
