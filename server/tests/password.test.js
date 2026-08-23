const { test, describe } = require("node:test");
const assert = require("node:assert");
const bcrypt = require("bcrypt");

process.env.JWT_SECRET = "test-secret-test-secret-test-secret-0123456789";
process.env.JWT_REFRESH_SECRET = "test-refresh-test-refresh-test-refresh-9876543210";

const { comparePassword } = require("../utils/password");

describe("password utils", () => {
  test("comparePassword validates a bcrypt hash", async () => {
    const hash = await bcrypt.hash("s3cure-Passw0rd!", 4);
    assert.strictEqual(await comparePassword("s3cure-Passw0rd!", hash), true);
    assert.strictEqual(await comparePassword("wrong-password", hash), false);
  });
});
