const { test } = require("node:test");
const assert = require("node:assert/strict");
const { redactUrl, redactMessage } = require("../../utils/redact");

test("redactMessage scrubs cookie and set-cookie values", () => {
  const msg = 'GET / HTTP/1.1\ncookie: sessionid=abc123secret\nX-Set-Cookie: a=1; HttpOnly';
  const out = redactMessage(msg);
  assert.ok(!out.includes("abc123secret"), out);
  assert.ok(!out.includes("sessionid=abc123secret"), out);
  assert.ok(out.includes("<redacted>"), out);
});

test("redactMessage scrubs bearer tokens and bare JWTs", () => {
  const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";
  const bearer = redactMessage(`Authorization: Bearer ${jwt}`);
  assert.ok(!bearer.includes(jwt));
  assert.ok(bearer.includes("Bearer <redacted>"), bearer);

  const bare = redactMessage(`leaked token is ${jwt} and more`);
  assert.ok(!bare.includes(jwt));
  assert.ok(bare.includes("<redacted-jwt>"), bare);
});

test("redactMessage scrubs sensitive query params in free-form text", () => {
  const out = redactMessage("downloaded https://cdn.example.com/v.mp4?sig=abcXYZ&token=secret123&ok=1");
  assert.ok(!out.includes("abcXYZ"));
  assert.ok(!out.includes("secret123"));
  assert.ok(out.includes("ok=1"));
  assert.ok(out.includes("sig=<redacted>"));
});

test("redactUrl scrubs sensitive query keys but keeps neutral ones", () => {
  const out = redactUrl("https://cdn.example.com/v.mp4?sig=deadbeef&range=0-100");
  assert.ok(!out.includes("deadbeef"));
  assert.ok(out.includes("range=0-100"));
});