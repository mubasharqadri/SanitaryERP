import test from "node:test";
import assert from "node:assert/strict";
import { isoDate, todayISO } from "../src/lib/utils";

test("business dates use Asia/Karachi instead of UTC", () => {
  const previous = process.env.APP_TIME_ZONE;
  process.env.APP_TIME_ZONE = "Asia/Karachi";
  try {
    assert.equal(todayISO(new Date("2026-12-31T19:30:00.000Z")), "2027-01-01");
    assert.equal(isoDate(new Date("2026-12-31T18:30:00.000Z")), "2026-12-31");
  } finally {
    if (previous === undefined) delete process.env.APP_TIME_ZONE;
    else process.env.APP_TIME_ZONE = previous;
  }
});
