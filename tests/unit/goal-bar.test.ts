import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_GOAL_BUDGET, formatElapsed, formatTokens, parseGoalCommand } from "../../src/lib/goalBar.ts";

test("parseGoalCommand: '/goal' and 'My goal is:' both start a goal", () => {
  assert.equal(parseGoalCommand("/goal research local LLMs"), "research local LLMs");
  assert.equal(parseGoalCommand("My goal is: research local LLMs"), "research local LLMs");
  assert.equal(parseGoalCommand("  /goal   plan my week  "), "plan my week");
});

test("parseGoalCommand: anything else, or an empty objective, is not a goal", () => {
  assert.equal(parseGoalCommand("hello"), null);
  assert.equal(parseGoalCommand("/goal"), null);
  assert.equal(parseGoalCommand("/goal   "), null);
  assert.equal(parseGoalCommand("My goal is:"), null);
  // No colon: ordinary chat, not the goal command — the colon is what
  // tells the command form apart from a natural sentence.
  assert.equal(parseGoalCommand("my goal is to nap"), null);
  assert.equal(parseGoalCommand(""), null);
});

test("formatElapsed: seconds, then minutes, then hours", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(12_000), "12s");
  assert.equal(formatElapsed(59_900), "59s");
  assert.equal(formatElapsed(61_000), "1m 01s");
  assert.equal(formatElapsed(184_000), "3m 04s");
  assert.equal(formatElapsed(3_600_000), "1h 00m");
  assert.equal(formatElapsed(3_661_000), "1h 01m");
  assert.equal(formatElapsed(-500), "0s");
});

test("formatTokens: thousands separators", () => {
  assert.equal(formatTokens(0), "0 tokens");
  assert.equal(formatTokens(999), "999 tokens");
  assert.equal(formatTokens(1234), "1,234 tokens");
  assert.equal(formatTokens(1_234_567), "1,234,567 tokens");
});

test("DEFAULT_GOAL_BUDGET is a small bound, not open-ended", () => {
  assert.ok(DEFAULT_GOAL_BUDGET > 0 && DEFAULT_GOAL_BUDGET <= 12);
});
