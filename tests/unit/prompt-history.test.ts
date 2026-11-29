import assert from "node:assert/strict";
import { test } from "node:test";
import { historyDown, historyUp, type HistoryWalk } from "../../src/lib/promptHistory.ts";

test("history walk: Up recalls newest first, Down returns to the draft", () => {
  const items = ["first", "second", "third"];
  let walk: HistoryWalk = { index: -1, draft: "" };
  let step = historyUp(items, walk, "draft text");
  assert.equal(step.text, "third");
  walk = step.walk;
  step = historyUp(items, walk, "third");
  assert.equal(step.text, "second");
  walk = step.walk;
  step = historyUp(items, walk, "second");
  assert.equal(step.text, "first");
  walk = step.walk;
  // Past the oldest prompt Up stays put.
  step = historyUp(items, walk, "first");
  assert.equal(step.text, "first");
  walk = step.walk;
  step = historyDown(items, walk);
  assert.equal(step.text, "second");
  walk = step.walk;
  step = historyDown(items, walk);
  assert.equal(step.text, "third");
  walk = step.walk;
  step = historyDown(items, walk);
  assert.equal(step.text, "draft text");
  assert.equal(step.walk.index, -1);
});

test("history walk: empty history leaves the text alone", () => {
  const walk: HistoryWalk = { index: -1, draft: "" };
  assert.equal(historyUp([], walk, "typing").text, "typing");
  assert.equal(historyDown([], walk).text, "");
});
