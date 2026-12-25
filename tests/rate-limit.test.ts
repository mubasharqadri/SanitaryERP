import test from "node:test";
import assert from "node:assert/strict";
import { clearLoginFailures, loginRateLimit, recordLoginFailure } from "../src/lib/rate-limit";

test("login throttling blocks repeated failures and resets after success", () => {
  const key = "test-login-throttle";
  clearLoginFailures(key);
  try {
    for (let i = 0; i < 10; i++) recordLoginFailure(key);
    const limited = loginRateLimit(key);
    assert.equal(limited.allowed, false);
    assert.ok(limited.retryAfter > 0);
    clearLoginFailures(key);
    assert.equal(loginRateLimit(key).allowed, true);
  } finally {
    clearLoginFailures(key);
  }
});
