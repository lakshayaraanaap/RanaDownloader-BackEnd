const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");

// env.js snapshots FFMPEG_PATH at require time and dotenv reads .env, so these
// cases are exercised in isolated child processes with a controlled environment.
function runWithFfmpegPath(ffmpegPath) {
  const script = `const { ffmpegBin } = require(${JSON.stringify(require.resolve("../../utils/ffmpegPath"))});
process.stdout.write(JSON.stringify({ fm: ffmpegBin("ffmpeg"), fp: ffmpegBin("ffprobe") }));`;
  const res = spawnSync(process.execPath, ["-e", script], {
    env: { ...process.env, FFMPEG_PATH: ffmpegPath, NODE_OPTIONS: "" },
    encoding: "utf8",
    windowsHide: true,
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

test("without FFMPEG_PATH, ffprobe never resolves to the ffmpeg-static binary", () => {
  // ffmpeg-static ships ONLY ffmpeg — before the fix, ffmpegBin("ffprobe")
  // returned the ffmpeg-static path, so startup/readiness probes passed while
  // every metadata/logo/audio op ran ffmpeg as if it were ffprobe.
  const { fm, fp } = runWithFfmpegPath("");
  assert.notEqual(fm, fp);
  assert.ok(fp.includes("ffmpeg-static") === false, `ffprobe must not be ffmpeg-static: ${fp}`);
  assert.equal(fp, process.platform === "win32" ? "ffprobe.exe" : "ffprobe");
  assert.ok(fm.includes("ffmpeg-static"), `ffmpeg may use ffmpeg-static: ${fm}`);
});

test("with FFMPEG_PATH, both binaries resolve inside that directory", () => {
  const { fm, fp } = runWithFfmpegPath("C:/ffmpeg/bin");
  const suffix = process.platform === "win32" ? ".exe" : "";
  assert.equal(fm, `C:\\ffmpeg\\bin\\ffmpeg${suffix}`);
  assert.equal(fp, `C:\\ffmpeg\\bin\\ffprobe${suffix}`);
});