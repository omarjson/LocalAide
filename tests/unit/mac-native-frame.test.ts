import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => JSON.parse(readFileSync(new URL(`../../src-tauri/${p}`, import.meta.url), "utf8"));
const rust = readFileSync(new URL("../../src-tauri/src/native.rs", import.meta.url), "utf8");

test("base config keeps the custom frame and names the main window", () => {
  const w = read("tauri.conf.json").app.windows;
  assert.equal(w.length, 1);
  assert.equal(w[0].label, "main");
  assert.equal(w[0].decorations, false);
});

test("macOS config turns native decorations on for the main window", () => {
  const w = read("tauri.macos.conf.json").app.windows;
  assert.equal(w.length, 1);
  assert.equal(w[0].label, "main");
  assert.equal(w[0].decorations, true);
  const base = read("tauri.conf.json").app.windows[0];
  for (const k of ["width", "height", "minWidth", "minHeight"]) assert.equal(w[0][k], base[k]);
});

test("native.rs windows keep the native frame on macOS only", () => {
  assert.match(rust, /\.decorations\(cfg!\(target_os = "macos"\)\)/);
  assert.doesNotMatch(rust, /\.decorations\(false\)\s*\n\s*\.title\("LocalAide"\)\s*\n\s*\.build/);
});
