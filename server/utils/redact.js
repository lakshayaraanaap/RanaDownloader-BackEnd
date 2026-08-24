/**
 * Redacts sensitive values from anything that ends up in logs:
 * signed/auth query parameters, Cookie / Authorization headers,
 * and raw JWT-shaped strings.
 */

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "key",
  "api_key",
  "apikey",
  "secret",
  "password",
  "sig",
  "signature",
  "auth",
  "authorization",
  "sessionid",
  "session_id",
  "sid",
  "expires",
  "expire",
  "expiry",
  "hmac",
  "code",
  "credential",
  "credentials",
]);

// JWTs and other opaque bearer-ish strings (defensive second layer).
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}\.?[A-Za-z0-9_.-]*/g;
const BEARER_PATTERN = /(bearer\s+)[A-Za-z0-9._-]{10,}/gi;

/** Rewrite a URL string so sensitive query values become <redacted>. */
function redactUrl(urlString) {
  if (typeof urlString !== "string" || !urlString) return urlString;
  let parsed;
  try {
    parsed = new URL(urlString, "http://_relative.invalid");
  } catch {
    return "[unparsable-url]";
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      parsed.searchParams.set(key, "<redacted>");
    }
  }
  const out = parsed.toString();
  // Undo the synthetic base for relative inputs.
  return urlString.startsWith("/")
    ? out.replace(/^http:\/\/_relative\.invalid/, "")
    : out;
}

/** Scrub cookies, bearer tokens, JWTs and signed query params from text. */
function redactMessage(message) {
  if (typeof message !== "string") return message;
  let out = message;

  // Cookie headers: keep the header name, drop the value.
  out = out.replace(/(cookie\s*:\s*)[^\r\n;"]+/gi, "$1<redacted>");
  // Set-Cookie style pairs.
  out = out.replace(
    /((?:set-cookie\s*[:=]\s*)([\w.-]+)=)[^;\r\n"]+/gi,
    (_m, prefix, name) => `${prefix}${name}=<redacted>`
  );
  out = out.replace(BEARER_PATTERN, "$1<redacted>");
  out = out.replace(JWT_PATTERN, "<redacted-jwt>");

  // Query params anywhere in free-form text (URLs inside log lines).
  out = out.replace(
    /([?&])([\w.-]+)=([^&\s"'<>]+)/g,
    (match, sep, key, value) => {
      if (!SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) return match;
      if (value.includes("<redacted")) return match;
      return `${sep}${key}=<redacted>`;
    }
  );
  return out;
}

/** Redact an HTTP request line like "/path?a=1&token=xyz". */
function redactRequestPath(req) {
  if (!req || !req.originalUrl) return "";
  return redactUrl(req.originalUrl);
}

module.exports = { redactUrl, redactMessage, redactRequestPath, SENSITIVE_QUERY_KEYS };
