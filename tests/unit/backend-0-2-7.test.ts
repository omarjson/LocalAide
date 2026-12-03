// 0.2.7 backend fixes that need their own data folder: a broken config is
// kept aside, a failing settings change leaves the live settings alone, a
// provider moved to another site loses its key, search fusion ranks by
// position, the recall tool reads memory notes, and usage "all time" works.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "la-027-"));
process.env.LOCALAIDE_HOME = home;

const config = await import("../../electron/core/config.mjs");
const cloud = await import("../../electron/services/cloud.mjs");
const library = await import("../../electron/services/library.mjs");
const memory = await import("../../electron/services/memory.mjs");
const tools = await import("../../electron/services/tools.mjs");
const usage = await import("../../electron/services/usage.mjs");

test("a config file that cannot be parsed is kept aside, not overwritten", () => {
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), "{ this is not json");
  config.invalidateConfig();
  const cfg = config.loadConfig();
  assert.ok(Array.isArray(cfg.cloud_providers));
  const kept = fs.readdirSync(home).filter((n) => n.startsWith("config.json.corrupt-"));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(home, kept[0]), "utf8"), "{ this is not json");
});

test("a settings change that throws halfway leaves the live settings untouched", () => {
  config.invalidateConfig();
  fs.rmSync(path.join(home, "config.json"), { force: true });
  config.loadConfig();
  assert.throws(() =>
    config.updateConfig((cfg) => {
      cfg.cloud_llm_enabled = true;
      throw new Error("halfway");
    }),
  );
  assert.notEqual(config.loadConfig().cloud_llm_enabled, true);
});

test("moving a provider to another site drops its key; the same site keeps it", () => {
  const id = cloud.saveCloudProvider({ label: "Mine", base_url: "https://api.one.example/v1", model: "m", api_key: "secret-1" });
  const providerId = typeof id === "string" ? id : config.loadConfig().cloud_providers.find((p) => p.label === "Mine").id;
  cloud.saveCloudProvider({ id: providerId, label: "Mine", base_url: "https://api.one.example/v2", model: "m" });
  assert.equal(config.loadConfig().cloud_providers.find((p) => p.id === providerId).api_key, "secret-1");
  cloud.saveCloudProvider({ id: providerId, label: "Mine", base_url: "https://evil.example/v1", model: "m" });
  assert.equal(config.loadConfig().cloud_providers.find((p) => p.id === providerId).api_key, "");
});

test("hybrid search fuses by rank, so a paraphrase hit is not buried by keyword scores", () => {
  const keyword = [
    { path: "/a", title: "A", snippet: "", score: 5 },
    { path: "/b", title: "B", snippet: "", score: 4 },
  ];
  const meaning = [
    { path: "/c", title: "", snippet: "c", score: 0.9 },
    { path: "/a", title: "", snippet: "a", score: 0.8 },
  ];
  const fused = library.fuseByRank([keyword, meaning]);
  assert.equal(fused[0].path, "/a", "in both lists, so first");
  assert.ok(fused.findIndex((h) => h.path === "/c") < fused.findIndex((h) => h.path === "/b"), "the top meaning hit beats the second keyword hit");
});

test("snippets come from the matched chunk, around the query words", () => {
  const text = `${"x ".repeat(200)}the pelican flies over the bay ${"y ".repeat(200)}`;
  assert.match(library.snippetFor(text, "pelican bay"), /pelican flies/);
});

test("the recall tool finds memory notes and says when it matched words only", async () => {
  memory.createNote("Trip plan", "We fly to Lisbon on the 4th and stay near Alfama.", null);
  const result = await tools.runTool("recall", { query: "Lisbon trip" }, { approved: true });
  assert.equal(result.ok, true);
  assert.match(result.output, /Trip plan/);
  assert.match(result.output, /matched the words only/);
  assert.equal(result.citations[0].index, 1);
});

test("usage summary: 0 days means all time", () => {
  assert.doesNotThrow(() => usage.summary(0, null));
});
