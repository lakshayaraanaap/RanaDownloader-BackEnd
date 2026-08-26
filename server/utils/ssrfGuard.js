const net = require("net");
const dns = require("dns").promises;
const dnsCb = require("dns");
const { AppError } = require("./errorFormatter");

/**
 * Server-Side Request Forgery (SSRF) guard.
 *
 * User-supplied media URLs (e.g. ?mediaUrl= on /api/download/direct) are
 * fetched by this server. Without validation an attacker can point them at
 * internal services, loopback admin panels, or cloud metadata endpoints.
 * Every URL fetched server-side must pass through assertPublicHttpUrl().
 */

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true; // this-network, private, loopback
    if (a === 169 && b === 254) return true; // link-local incl. 169.254.169.254 metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // private
    if (a === 192 && b === 168) return true; // private
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // multicast + reserved
    return false;
  }
  const v6 = ip.toLowerCase();
  if (v6 === "::" || v6 === "::1") return true;
  if (v6.startsWith("fe8") || v6.startsWith("fe9") || v6.startsWith("fea") || v6.startsWith("feb")) return true; // link-local
  if (v6.startsWith("fc") || v6.startsWith("fd")) return true; // unique local
  if (v6.startsWith("::ffff:")) return isPrivateIp(v6.slice(7)); // IPv4-mapped
  return false;
}

function isInternalHostname(hostname) {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".localdomain")
  );
}

/**
 * Validate that a URL is a public http(s) resource. Resolves DNS and rejects
 * when any resolved address is private/loopback/link-local. Returns the
 * parsed URL on success; throws AppError(400) otherwise.
 */
async function assertPublicHttpUrl(urlString) {
  let url;
  try {
    url = new URL(urlString);
  } catch {
    throw new AppError("Invalid media URL", 400);
  }

  if (!["http:", "https:"].includes(url.protocol)) {
    throw new AppError("Unsupported media URL protocol", 400);
  }

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isInternalHostname(host)) {
    throw new AppError("Blocked media URL host", 400);
  }

  const allowLoopback = allowTestLoopback();

  if (net.isIP(host)) {
    if (isPrivateIp(host) && !(allowLoopback && isLoopbackIp(host))) {
      throw new AppError("Blocked media URL host", 400);
    }
    return url;
  }

  let records;
  try {
    records = await dns.lookup(host, { all: true });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError("Could not resolve media URL host", 400);
  }

  for (const record of records) {
    if (isPrivateIp(record.address) && !(allowLoopback && isLoopbackIp(record.address))) {
      throw new AppError("Blocked media URL host", 400);
    }
  }
  return url;
}

/**
 * Test-only escape hatch: when NODE_ENV === "test" and
 * SSRF_ALLOW_LOOPBACK=1, literal loopback addresses are permitted so unit
 * tests can exercise the HTTP client against local fixture servers.
 * Read lazily so tests can toggle it per-test via process.env.
 */
function allowTestLoopback() {
  return (
    process.env.NODE_ENV === "test" &&
    /^(1|true|yes)$/i.test(process.env.SSRF_ALLOW_LOOPBACK || "")
  );
}

function isLoopbackIp(ip) {
  return ip === "127.0.0.1" || ip === "::1";
}

/**
 * A connect-time `lookup` hook for http/https.request(). assertPublicHttpUrl()
 * resolves DNS before the request, but the HTTP client would resolve again —
 * a rebinding DNS server could answer the second query with a private IP.
 * This hook validates every address the client actually connects to.
 */
function makeGuardedLookup() {
  return function guardedLookup(hostname, options, callback) {
    // dnsCb is the callback-style API — the promises API would ignore the
    // callback and the request would hang forever.
    dnsCb.lookup(hostname, { all: true, verbatim: true }, (err, records) => {
      if (err) return callback(err);
      const allowLoopback = allowTestLoopback();
      const ok = [];
      for (const record of records) {
        if (isPrivateIp(record.address) && !(allowLoopback && isLoopbackIp(record.address))) {
          return callback(new AppError("Blocked media URL host", 400));
        }
        ok.push(record);
      }
      if (ok.length === 0) return callback(new Error(`Could not resolve ${hostname}`));

      // Node calls this hook with all:true when autoSelectFamily is enabled
      // (default since Node 20) and expects an array of {address, family};
      // otherwise it expects a single (address, family) pair.
      if (options?.all) return callback(null, ok);

      const family = options?.family || 0;
      const pick =
        (family ? ok.find((r) => r.family === family) : null) || ok[0];
      callback(null, pick.address, pick.family);
    });
  };
}

module.exports = { assertPublicHttpUrl, isPrivateIp, makeGuardedLookup };
