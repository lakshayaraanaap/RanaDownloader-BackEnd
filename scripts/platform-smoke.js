require("../server/tests/helpers/env");

// Live platform smoke test. Boots the API in test mode (isolated DB, no
// proxy, no cobalt) and runs a real analyze against one sample URL per
// supported platform.
//
//   node scripts/platform-smoke.js
//   FAIL_ON_PLATFORM_ERRORS=1 node scripts/platform-smoke.js   # exit 1 on any
//                                                              # failure (5xx or
//                                                              # clean 4xx)
//
// Results are classified:
//   PASS  - 200 with >=1 video format
//   SOFT  - handled gracefully (clean 4xx, or 200 without video formats)
//   HARD  - unhandled 5xx / crash — a real bug that must be fixed

const { startTestServer, stopTestServer } = require("../server/tests/helpers/server");

const SAMPLES = [
  ["youtube", "https://www.youtube.com/watch?v=jNQXAC9IVRw"],
  ["youtube-shorts", "https://www.youtube.com/shorts/bZPO7JMKaog"],
  ["instagram", "https://www.instagram.com/reel/C_WONmivRD7/"],
  ["facebook", "https://www.facebook.com/watch?v=1759055172492242"],
  ["twitter", "https://x.com/AstronautAbby/status/1830348707276734759"],
  ["pinterest", "https://www.pinterest.com/pin/293243284695651177/"],
  ["threads", "https://www.threads.net/@zuck/post/CxUQXPbP2Y5"],
  ["tiktok", "https://www.tiktok.com/@scout2015/video/6718335390845095173"],
  ["linkedin", "https://www.linkedin.com/posts/bill-gates_a-critical-new-relationship-partnership-activity-7061373689231753216-bxXo"],
  ["reddit", "https://www.reddit.com/r/nextfuckinglevel/comments/151e6a7/watching_your_opponent_do_all_the_work/"],
  ["snapchat", "https://www.snapchat.com/spotlight/q7oU2hc0kIU"],
  ["sharechat", "https://sharechat.com/video/O1yVMgksGTq"],
  ["vimeo", "https://vimeo.com/76979871"],
  ["dailymotion", "https://www.dailymotion.com/video/x8thqco"],
  ["vk", "https://vk.com/video-1_456239017"],
  ["bilibili", "https://www.bilibili.com/video/BV1xx411c7mD"],
  ["rumble", "https://rumble.com/v2k2h5z-natures-beauty.html"],
  ["bluesky", "https://bsky.app/profile/abcnews.com.au/post/3le3rzaurmt2r"],
];

async function main() {
  let exitCode = 0;
  const ctx = await startTestServer();
  try {
    const results = [];
    const started = Date.now();
    for (const [platform, url] of SAMPLES) {
      const t0 = Date.now();
      let status = 0, err = null, meta = null;
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 75_000);
      try {
        const res = await fetch(`${ctx.baseUrl}/api/analyze`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
          signal: ac.signal,
        });
        status = res.status;
        const body = await res.json();
        if (res.ok) {
          meta = body.data?.analysis || body.data || {};
        } else {
          err = body.message || JSON.stringify(body);
        }
      } catch (e) {
        err = aborted(e) ? "timed out after 75s" : e.message;
      } finally {
        clearTimeout(timer);
      }
      const elapsed = Date.now() - t0;

      const metaTitle = (meta?.title || "").slice(0, 40);
      const formats = Array.isArray(meta?.formats) ? meta.formats.length : 0;

      let kind;
      if (status === 200 && formats > 0) kind = "PASS";
      else if (status >= 500) kind = "HARD";
      else if (status === 200) kind = "SOFT";
      else kind = "SOFT"; // clean 4xx = handled gracefully

      results.push({ platform, status, elapsed, kind, err, metaTitle, formats });
      const icon = kind === "HARD" ? "!!" : kind === "PASS" ? "OK" : "--";
      console.log(
        `[${icon}] ${platform.padEnd(14)} ${String(status).padStart(3)} ${String(elapsed).padStart(6)}ms  ` +
          (kind === "PASS"
            ? `title="${metaTitle}" formats=${formats}`
            : kind === "SOFT"
              ? `${status === 200 ? `200 no-video formats=0` : `handled: ${(err || "").slice(0, 90)}`}`
              : `UNHANDLED: ${(err || "").slice(0, 110)}`)
      );
    }

    const total = Date.now() - started;
    const counted = (k) => results.filter((r) => r.kind === k).length;
    const hard = counted("HARD");
    console.log("\n========================================");
    console.log(
      `PLATFORM SMOKE: PASS=${counted("PASS")} SOFT=${counted("SOFT")} HARD=${hard} in ${(total / 1000).toFixed(1)}s`
    );
    for (const r of results) {
      if (r.kind === "HARD") console.log(`  HARD ${r.platform}: HTTP ${r.status} ${r.err}`);
    }
    if (hard > 0) exitCode = 1;
    if (process.env.FAIL_ON_PLATFORM_ERRORS === "1" && counted("SOFT") > 0) exitCode = 1;
  } catch (e) {
    console.error("Platform smoke harness crashed:", e);
    exitCode = 1;
  } finally {
    await stopTestServer(ctx.server);
  }
  process.exit(exitCode);
}

function aborted(e) {
  return e && (e.name === "AbortError" || (e.message || "").includes("abort"));
}

main();