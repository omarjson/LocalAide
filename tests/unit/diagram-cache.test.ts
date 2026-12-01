import assert from "node:assert/strict";
import { test } from "node:test";
import { cachedDiagram, clearDiagramCache, diagramKey, renderDiagramOnce } from "../../src/lib/diagramCache.ts";

test("a failed diagram fails once and is never retried", async () => {
  clearDiagramCache();
  let calls = 0;
  const key = diagramKey("dark", "bar title Sample");
  const draw = async () => {
    calls += 1;
    throw new Error("No diagram type detected\nmore lines");
  };
  const [a, b] = await Promise.all([renderDiagramOnce(key, draw), renderDiagramOnce(key, draw)]);
  const c = await renderDiagramOnce(key, draw);
  assert.equal(calls, 1);
  assert.deepEqual(a, { ok: false, message: "No diagram type detected" });
  assert.deepEqual(b, a);
  assert.deepEqual(c, a);
  assert.deepEqual(cachedDiagram(key), a);
});

test("a good diagram is drawn once per theme and source", async () => {
  clearDiagramCache();
  let calls = 0;
  const draw = async () => ((calls += 1), "data:x");
  await renderDiagramOnce(diagramKey("dark", "graph TD;A-->B"), draw);
  await renderDiagramOnce(diagramKey("dark", "graph TD;A-->B"), draw);
  await renderDiagramOnce(diagramKey("light", "graph TD;A-->B"), draw);
  assert.equal(calls, 2);
});
