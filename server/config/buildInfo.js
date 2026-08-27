const { execFileSync } = require("child_process");

/**
 * Commit fingerprint exposed on /health and /ready so the serving build can be
 * verified at a glance from the outside (deploy-vs-code mismatch debugging).
 * Render injects RENDER_GIT_COMMIT for GitHub-connected services; locally we
 * fall back to `git rev-parse --short HEAD`.
 */
function detectCommit() {
  const injected = process.env.RENDER_GIT_COMMIT;
  if (injected) return injected.slice(0, 7);
  try {
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2000,
    })
      .toString()
      .trim();
  } catch {
    return "unknown";
  }
}

module.exports = { commit: detectCommit() };