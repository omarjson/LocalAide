import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelChoice } from "../../src/lib/api/bindings.ts";
import { loadRecentModels, recordRecentModel, recentModels, saveRecentModels, MAX_RECENT_MODELS } from "../../src/lib/recentModels.ts";
import { clearProjectDefault, defaultFor, loadProjectDefaults, saveProjectDefaults, setProjectDefault } from "../../src/lib/projectDefaults.ts";
import { shortName, splitLegacy } from "../../src/lib/modelPicker.ts";

/** Swap in an in-memory localStorage for the duration of a test. */
function withFakeStorage(run: () => void): void {
  const store = new Map<string, string>();
  const fake = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: fake });
  try {
    run();
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

const model = (key: string, over: Partial<ModelChoice> = {}): ModelChoice => ({
  key,
  provider_id: key.includes(":") ? key.split(":")[0] : null,
  provider_label: "Test",
  model: key.split(":").pop() ?? key,
  name: key,
  local: key.startsWith("local:"),
  reasoning: false,
  vision: false,
  tools: false,
  context: null,
  efforts: [],
  free: false,
  favorite: false,
  active: false,
  size_bytes: null,
  ...over,
});

test("recents: a pick moves to the front, dedupes, and caps at 8", () => {
  assert.deepEqual(recordRecentModel([], "local:a"), ["local:a"]);
  assert.deepEqual(recordRecentModel(["local:a", "local:b"], "local:b"), ["local:b", "local:a"]);
  const full = Array.from({ length: MAX_RECENT_MODELS }, (_, i) => `local:m${i}`);
  assert.equal(recordRecentModel(full, "local:new").length, MAX_RECENT_MODELS);
  assert.equal(recordRecentModel(full, "local:new")[0], "local:new");
  assert.equal(recordRecentModel(full, "local:m0").length, MAX_RECENT_MODELS);
});

test("recents: save/load round-trips; garbage reads as none", () => {
  withFakeStorage(() => {
    assert.deepEqual(loadRecentModels(), []);
    saveRecentModels(["local:a", "local:b"]);
    assert.deepEqual(loadRecentModels(), ["local:a", "local:b"]);
    localStorage.setItem("localaide-recent-models", "not json");
    assert.deepEqual(loadRecentModels(), []);
  });
});

test("recents: only still-listed models, in recency order", () => {
  const choices = { models: [model("local:b"), model("local:a"), model("local:c")], groups: [], active_key: null, local_loaded: true, online_allowed: true };
  assert.deepEqual(
    recentModels(choices, ["local:a", "local:gone", "local:b"]).map((m) => m.key),
    ["local:a", "local:b"],
  );
  assert.deepEqual(recentModels(null, ["local:a"]), []);
});

test("project defaults: set, read, and clear per folder", () => {
  const one = setProjectDefault({}, "/docs/site", "local:qwen", "high");
  assert.deepEqual(defaultFor(one, "/docs/site"), { model_key: "local:qwen", effort: "high" });
  assert.equal(defaultFor(one, null), null);
  assert.equal(defaultFor(one, "/docs/other"), null);
  assert.equal(defaultFor(clearProjectDefault(one, "/docs/site"), "/docs/site"), null);
  assert.deepEqual(setProjectDefault({}, "", "local:qwen", null), {});
});

test("project defaults: save/load round-trips; garbage reads as none", () => {
  withFakeStorage(() => {
    assert.deepEqual(loadProjectDefaults(), {});
    saveProjectDefaults({ "/docs/site": { model_key: "local:qwen", effort: null } });
    assert.deepEqual(loadProjectDefaults(), { "/docs/site": { model_key: "local:qwen", effort: null } });
    localStorage.setItem("localaide-project-defaults", JSON.stringify({ "/docs/site": { model_key: 42 } }));
    assert.deepEqual(loadProjectDefaults(), {});
  });
});

test("picker rows: short name wins, legacy splits out of the current list", () => {
  assert.equal(shortName(model("kilo:a/b", { name: "Vendor: Long Name", short_name: "Short" })), "Short");
  assert.equal(shortName(model("local:a", { name: "Qwen3.5 9B" })), "Qwen3.5 9B");
  const split = splitLegacy([model("local:a"), model("local:b", { legacy: true }), model("local:c", { legacy: true })]);
  assert.deepEqual(split.current.map((m) => m.key), ["local:a"]);
  assert.deepEqual(split.legacy.map((m) => m.key), ["local:b", "local:c"]);
});
