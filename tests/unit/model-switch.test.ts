import assert from "node:assert/strict";
import { test } from "node:test";
import { modelSwitchDivider } from "../../src/lib/modelSwitch.ts";

test("modelSwitchDivider: names both models and warns quality may differ", () => {
  const d = modelSwitchDivider("LFM2.5 350M", "Qwen3.5 0.8B");
  assert.equal(d.role, "system");
  assert.equal(d.divider, true);
  assert.equal(d.content, "Changed from LFM2.5 350M to Qwen3.5 0.8B — results may differ in quality");
  assert.equal(typeof d.ts, "number");
});

test("modelSwitchDivider: blank labels fall back instead of an empty line", () => {
  const d = modelSwitchDivider("  ", "");
  assert.equal(d.content, "Changed from the previous model to the new model — results may differ in quality");
});

test("modelSwitchDivider: labels are trimmed", () => {
  const d = modelSwitchDivider("  LFM2.5 350M  ", "  Qwen3.5 0.8B ");
  assert.equal(d.content, "Changed from LFM2.5 350M to Qwen3.5 0.8B — results may differ in quality");
});
