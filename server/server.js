const app = require("./app");
const env = require("./config/env");
const connectDB = require("./config/db");
const logger = require("./utils/logger");

const startServer = async () => {
  try {
    await connectDB();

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

    process.on("unhandledRejection", (err) => {
      logger.error(`Unhandled Rejection: ${err.message}`);
      server.close(() => process.exit(1));
    });

    process.on("uncaughtException", (err) => {
      logger.error(`Uncaught Exception: ${err.message}`);
      server.close(() => process.exit(1));
    });
  } catch (error) {
    logger.error(`Failed to start server: ${error.message}`);
    process.exit(1);
  }
};

startServer();
