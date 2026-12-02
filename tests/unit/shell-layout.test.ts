import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { clampWidth, dragWidth, keyWidth, loadWidth, saveWidth } from "../../src/lib/resize.ts";
import { MORE_SCREEN_IDS, SCREEN_REGISTRY } from "../../src/lib/screens.ts";

const read = (p: string) => readFileSync(new URL(`../../${p}`, import.meta.url), "utf8");

test("clampWidth keeps a width inside its limits", () => {
  assert.equal(clampWidth(100, 200, 400), 200);
  assert.equal(clampWidth(900, 200, 400), 400);
  assert.equal(clampWidth(300.6, 200, 400), 301);
  assert.equal(clampWidth(Number.NaN, 200, 400), 200);
});

test("dragWidth grows with the pointer on a right edge and shrinks on a left edge", () => {
  assert.equal(dragWidth(256, 40, "right", 200, 420), 296);
  assert.equal(dragWidth(288, 40, "left", 240, 520), 248);
  assert.equal(dragWidth(288, -400, "left", 240, 520), 520);
  assert.equal(dragWidth(256, -400, "right", 200, 420), 200);
});

test("keyWidth: arrows step, Home and End jump, other keys do nothing", () => {
  assert.equal(keyWidth("ArrowRight", 256, "right", 200, 420), 272);
  assert.equal(keyWidth("ArrowLeft", 256, "right", 200, 420), 240);
  assert.equal(keyWidth("ArrowLeft", 288, "left", 240, 520), 304);
  assert.equal(keyWidth("Home", 300, "right", 200, 420), 200);
  assert.equal(keyWidth("End", 300, "right", 200, 420), 420);
  assert.equal(keyWidth("ArrowRight", 415, "right", 200, 420), 420);
  assert.equal(keyWidth("a", 300, "right", 200, 420), null);
});

test("loadWidth and saveWidth round-trip and clamp a bad saved value", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(loadWidth("w", 256, 200, 420, store), 256);
  saveWidth("w", 333.4, store);
  assert.equal(loadWidth("w", 256, 200, 420, store), 333);
  data.set("w", "9999");
  assert.equal(loadWidth("w", 256, 200, 420, store), 420);
  data.set("w", "junk");
  assert.equal(loadWidth("w", 256, 200, 420, store), 256);
  assert.equal(loadWidth("w", 256, 200, 420, null), 256);
});

test("every screen is in the primary sidebar or the More menu", () => {
  const primary = ["chat", "search", "settings"];
  for (const s of SCREEN_REGISTRY) {
    assert.ok(primary.includes(s.id) || MORE_SCREEN_IDS.includes(s.id), `${s.id} is unreachable from the sidebar`);
  }
  for (const id of MORE_SCREEN_IDS) assert.ok(!primary.includes(id));
});

test("the More menu also lists skills, bots, source control and decisions", () => {
  const app = read("src/App.svelte");
  for (const id of ["skills", "bots", "pullrequests", "decisions"]) {
    assert.match(app, new RegExp(`\\{ id: "${id}", label:`));
  }
  assert.match(app, /aria-label="More screens"/);
});

test("the shell gives windows a native frame and the renderer draws no second bar", () => {
  // Tauri (was: electron/main.mjs, deleted with the Electron shell).
  // The Rust shell builds the main window with native decorations and
  // pop-outs with decorations on macOS only; the renderer draws its own
  // chrome header everywhere except macOS, so there is never a second bar.
  const native = read("src-tauri/src/native.rs");
  assert.match(native, /\.decorations\(true\)/);
  assert.match(native, /\.decorations\(cfg!\(target_os = "macos"\)\)/);
  const bar = read("src/components/TitleBar.svelte");
  assert.match(bar, /\{#if !isMac\}\s*<header/);
});

test("the collapse button is the first control in the sidebar and the panels are resizable", () => {
  const app = read("src/App.svelte");
  assert.ok(app.indexOf('data-nav="collapse"') < app.indexOf("New chat\n"));
  assert.match(app, /<ResizeHandle[\s\S]*?Resize the sidebar/);
  assert.match(read("src/components/PanelRail.svelte"), /<ResizeHandle/);
  const handle = read("src/components/ResizeHandle.svelte");
  assert.match(handle, /role="separator"/);
  assert.match(handle, /tabindex="0"/);
});

test("the chat measure is fluid with a clamp", () => {
  assert.match(read("src/screens/ChatScreen.svelte"), /max-w-\[min\(100%,clamp\(/);
});
