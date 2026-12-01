// Regression tests for the Dec 1 Linux finding: on a fresh install the model
// catalog was empty (version 0, "checked Jan 1, 1970") and "Update list"
// never populated it. Three defects stacked:
//   1. the refresh handler wrote the fetched catalog to disk, then called
//      resetCatalogCache(), which deletes the cache file — every refresh
//      was a no-op that returned the empty built-in catalog;
//   2. even if the file had survived, the cache is written as
//      { manifest, fetched_at } and manifest() only accepted the raw shape;
//   3. the Tauri bundle never shipped catalog/models.json (no resources
//      entry), so the built-in fallback was empty too.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

// ipc.mjs pulls in services that import "electron"; the sidecar resolves it
// through this stub loader, so the test must too.
register(new URL("../../electron/electron-stub-loader.mjs", import.meta.url));

const repoCatalog = JSON.parse(fs.readFileSync(new URL("../../catalog/models.json", import.meta.url), "utf8"));

const mini = {
  version: 99,
  updated_at: 1700000000,
  signature: "x",
  models: [
    {
      id: "test/tiny",
      name: "Test Tiny",
      sha256: "a".repeat(64),
      size: 100,
      url: "https://example.com/tiny.gguf",
    },
  ],
};

function freshHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-catalog-"));
  process.env.LOCALAIDE_HOME = home;
  return home;
}

test("manifest() reads the wrapper-shaped cache file the refresh handler writes", async () => {
  const home = freshHome();
  fs.writeFileSync(path.join(home, "catalog-cache.json"), JSON.stringify({ manifest: mini, fetched_at: 1700000000 }));
  const models = await import("../../electron/services/models.mjs?case=wrapper");
  assert.equal(models.manifest().version, 99);
  assert.equal(models.catalogStatus().model_count, 1);
  assert.equal(models.catalogStatus().source, "refreshed");
});

test("manifest() still reads the raw-shaped cache file", async () => {
  const home = freshHome();
  fs.writeFileSync(path.join(home, "catalog-cache.json"), JSON.stringify(mini));
  const models = await import("../../electron/services/models.mjs?case=raw");
  assert.equal(models.manifest().version, 99);
  assert.equal(models.catalogStatus().model_count, 1);
});

test("model_catalog_refresh persists the fetched catalog and reports it", async () => {
  const home = freshHome();
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify(repoCatalog), { status: 200 })) as typeof fetch;
  try {
    const ipc = await import("../../electron/ipc.mjs?case=refresh");
    let dispatch: (event: unknown, req: { cmd: string; args: Record<string, unknown> }) => Promise<unknown>;
    ipc.registerCommands({ handle: (_channel: string, fn: typeof dispatch) => { dispatch = fn; } }, null);
    const status = (await dispatch!(null, { cmd: "model_catalog_refresh", args: {} })) as {
      version: number;
      model_count: number;
      source: string;
    };
    assert.equal(status.version, repoCatalog.version);
    assert.equal(status.model_count, repoCatalog.models.length);
    assert.equal(status.source, "refreshed");
    // The cache file must still exist after the refresh — before the fix the
    // handler deleted the file it had just written.
    assert.ok(fs.existsSync(path.join(home, "catalog-cache.json")));
    const status2 = (await dispatch!(null, { cmd: "model_catalog_status", args: {} })) as { version: number };
    assert.equal(status2.version, repoCatalog.version);
  } finally {
    globalThis.fetch = realFetch;
  }
});
