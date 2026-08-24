const { test, describe } = require("node:test");
const assert = require("node:assert");
const { AppError, formatError } = require("../utils/errorFormatter");

describe("errorFormatter", () => {
  test("operational errors expose their message and status", () => {
    const err = new AppError("Media not found", 404, [{ field: "url" }]);
    assert.strictEqual(err.statusCode, 404);
    assert.strictEqual(err.isOperational, true);

    const body = formatError(err);
    assert.deepStrictEqual(body, {
      success: false,
      message: "Media not found",
      errors: [{ field: "url" }],
    });
  });

  test("non-operational errors are masked as generic 500s", () => {
    const boom = new Error("ECONNRESET at internal socket");
    const body = formatError(boom);
    assert.deepStrictEqual(body, { success: false, message: "Internal server error" });
    // Default status for plain Errors
    const res = { statusCode: undefined };
    assert.ok(!("errors" in body));
    void res;
  });

  test("AppError defaults to 500", () => {
    assert.strictEqual(new AppError("boom").statusCode, 500);
  });
});
