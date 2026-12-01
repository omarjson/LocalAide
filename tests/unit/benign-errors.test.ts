import assert from "node:assert/strict";
import { test } from "node:test";
import { isBenignBrowserError } from "../../src/lib/benignErrors.ts";

test("ResizeObserver loop warnings are benign, real errors are not", () => {
  assert.equal(isBenignBrowserError("ResizeObserver loop completed with undelivered notifications."), true);
  assert.equal(isBenignBrowserError(new Error("ResizeObserver loop limit exceeded")), true);
  assert.equal(isBenignBrowserError({ message: "ResizeObserver loop completed with undelivered notifications." }), true);
  assert.equal(isBenignBrowserError(new Error("boom")), false);
  assert.equal(isBenignBrowserError(undefined), false);
});
