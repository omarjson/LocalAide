// Bug 1 (0.2.6 round 2): a database created before cloud_audit had base_url
// made every audit INSERT throw, which broke the model list.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-audit-"));
process.env.LOCALAIDE_HOME = home;

const { dbPath } = await import("../../electron/core/paths.mjs");
const dbMod = await import("../../electron/core/db.mjs");
const cloud = await import("../../electron/services/cloud.mjs");

test("legacy cloud_audit without base_url is migrated and audit writes succeed", () => {
  const file = dbPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const legacy = new DatabaseSync(file);
  legacy.exec(`CREATE TABLE cloud_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp INTEGER NOT NULL, host TEXT NOT NULL,
    provider_id TEXT NOT NULL DEFAULT '')`);
  legacy.close();

  cloud.auditCloud("p1", "https://api.example.com/v1", "", "load models", "3 models", 0, true);
  const rows = cloud.auditList(10);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].host, "api.example.com");
  assert.equal(rows[0].status, "ok");
});

test("an audit write failure never throws", () => {
  dbMod.run("DROP TABLE cloud_audit");
  dbMod.run("CREATE TABLE cloud_audit (id INTEGER PRIMARY KEY, timestamp INTEGER)");
  // Missing columns: INSERT fails inside auditCloud; it must be swallowed.
  assert.doesNotThrow(() => cloud.auditCloud("p1", "https://x.test/v1", "", "t", "s", 0, true));
  dbMod.closeDb();
});
