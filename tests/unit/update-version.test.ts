import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { isNewerVersion, offersUpdate } from "../../src/lib/updateOffer.ts";

const read = (p: string) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), "utf8"));

test("electron/version.json (shipped with the backend) matches package.json", () => {
  assert.equal(read("../../electron/version.json").version, read("../../package.json").version);
});

test("never offers an older or equal version", () => {
  assert.equal(isNewerVersion("0.2.6", "0.2.4"), false);
  assert.equal(isNewerVersion("0.2.6", "0.2.6"), false);
  assert.equal(isNewerVersion("0.2.6", "0.2.10"), true);
  assert.equal(offersUpdate({ update_available: true, current_version: "0.2.6", latest_version: "0.2.4" }), false);
  assert.equal(offersUpdate({ update_available: true, current_version: "0.2.6", latest_version: "0.3.0" }), true);
});

test("appVersion reads the bundled version file, not 0.0.0", async () => {
  const { appVersion } = await import("../../electron/services/updates.mjs");
  assert.equal(appVersion(), read("../../package.json").version);
});
