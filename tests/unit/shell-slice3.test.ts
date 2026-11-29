import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_SHORTCUTS,
  emptyShortcutContext,
  eventKey,
  normalizeKey,
  resolveShortcutCommand,
  whenMatches,
} from "../../src/lib/shortcuts.ts";
import { createNavHistory, navBack, navForward, navPush } from "../../src/lib/navHistory.ts";
import { popClosedView, pushClosedView, rememberClosedView, takeClosedView } from "../../src/lib/closedViews.ts";
import { hostOf, isWebUrl, normalizeUrl, recordHistory } from "../../src/lib/browser.ts";
import { fitsWithinDisplays } from "../../electron/core/windowState.mjs";

// ---- when-clauses ----------------------------------------------------------

test("when: empty clause always matches, unknown terms never do", () => {
  const ctx = emptyShortcutContext();
  assert.equal(whenMatches(undefined, ctx), true);
  assert.equal(whenMatches("", ctx), true);
  assert.equal(whenMatches("noSuchTerm", ctx), false);
  assert.equal(whenMatches("editableFocus &&", ctx), false);
});

test("when: !, &&, ||, and parens evaluate against the context", () => {
  const editing = { ...emptyShortcutContext(), editableFocus: true };
  const plain = emptyShortcutContext();
  assert.equal(whenMatches("!editableFocus", plain), true);
  assert.equal(whenMatches("!editableFocus", editing), false);
  assert.equal(whenMatches("!editableFocus && !terminalFocus", plain), true);
  assert.equal(whenMatches("editableFocus || browserFocus", plain), false);
  assert.equal(whenMatches("editableFocus || browserFocus", editing), true);
  assert.equal(whenMatches("!(editableFocus || browserFocus)", editing), false);
  assert.equal(whenMatches("browserFocus && !editableFocus", { ...plain, browserFocus: true }), true);
});

test("when: terminalFocus is always false in LocalAide, so !terminalFocus holds", () => {
  assert.equal(whenMatches("!terminalFocus", emptyShortcutContext()), true);
  assert.equal(whenMatches("terminalFocus", emptyShortcutContext()), false);
});

// ---- key matching ----------------------------------------------------------

test("normalizeKey: modifiers canonicalize, the + key survives", () => {
  assert.equal(normalizeKey("Mod+Alt+U"), "mod+alt+u");
  assert.equal(normalizeKey("mod+shift+t"), "mod+shift+t");
  assert.equal(normalizeKey("mod++"), "mod++");
  assert.equal(normalizeKey("mod+="), "mod+=");
  assert.equal(normalizeKey("mod+["), "mod+[");
  assert.equal(normalizeKey("/"), "/");
  assert.equal(normalizeKey("Ctrl+B"), "mod+b");
});

test("eventKey: Cmd/Ctrl collapse to mod, shifted punctuation drops shift", () => {
  assert.equal(eventKey({ key: "b", metaKey: true }), "mod+b");
  assert.equal(eventKey({ key: "B", ctrlKey: true }), "mod+b");
  assert.equal(eventKey({ key: "U", metaKey: true, altKey: true }), "mod+alt+u");
  assert.equal(eventKey({ key: "T", metaKey: true, shiftKey: true }), "mod+shift+t");
  assert.equal(eventKey({ key: "[", metaKey: true }), "mod+[");
  assert.equal(eventKey({ key: "?", shiftKey: true }), "?");
  assert.equal(eventKey({ key: "+", metaKey: true, shiftKey: true }), "mod++");
  assert.equal(eventKey({ key: "=", metaKey: true }), "mod+=");
});

test("resolveShortcutCommand: Cmd+B does not fire while typing in an input", () => {
  const editing = { ...emptyShortcutContext(), editableFocus: true };
  const plain = emptyShortcutContext();
  const cmd = resolveShortcutCommand({ key: "b", metaKey: true }, DEFAULT_SHORTCUTS, plain);
  assert.equal(cmd?.id, "sidebar.toggle");
  assert.equal(resolveShortcutCommand({ key: "b", metaKey: true }, DEFAULT_SHORTCUTS, editing), null);
  // Cmd+K still opens the palette from an input (GOAT: when !terminalFocus).
  assert.equal(resolveShortcutCommand({ key: "k", metaKey: true }, DEFAULT_SHORTCUTS, editing)?.id, "commandPalette.toggle");
});

test("resolveShortcutCommand: the slice's new bindings resolve", () => {
  const plain = emptyShortcutContext();
  assert.equal(resolveShortcutCommand({ key: "U", metaKey: true, altKey: true }, DEFAULT_SHORTCUTS, plain)?.id, "sidebar.toggleActivity");
  assert.equal(resolveShortcutCommand({ key: "T", metaKey: true, shiftKey: true }, DEFAULT_SHORTCUTS, plain)?.id, "view.reopenClosed");
  assert.equal(resolveShortcutCommand({ key: "[", metaKey: true }, DEFAULT_SHORTCUTS, plain)?.id, "navigation.back");
  assert.equal(resolveShortcutCommand({ key: "]", metaKey: true }, DEFAULT_SHORTCUTS, plain)?.id, "navigation.forward");
  assert.equal(resolveShortcutCommand({ key: "x", metaKey: true }, DEFAULT_SHORTCUTS, plain), null);
});

// ---- navigation history ----------------------------------------------------

test("navHistory: push skips repeats, back/forward walk, push drops the future", () => {
  let h = createNavHistory("chat");
  h = navPush(h, "chat");
  assert.deepEqual(h.entries, ["chat"]);
  h = navPush(h, "search");
  h = navPush(h, "memory");
  const back = navBack(h);
  assert.equal(back?.screen, "search");
  const back2 = navBack(back.history);
  assert.equal(back2?.screen, "chat");
  assert.equal(navBack(back2.history), null);
  const fwd = navForward(back2.history);
  assert.equal(fwd?.screen, "search");
  const branched = navPush(back.history, "settings");
  assert.deepEqual(branched.entries, ["chat", "search", "settings"]);
  assert.equal(navForward(branched), null);
});

// ---- closed views ----------------------------------------------------------

test("closedViews: push dedupes and caps, pop returns most recent first", () => {
  let stack = pushClosedView([], { kind: "chat", threadId: "a", title: "A", folder: null });
  stack = pushClosedView(stack, { kind: "browser", url: "https://example.com", title: "Example" });
  stack = pushClosedView(stack, { kind: "chat", threadId: "a", title: "A", folder: null });
  assert.equal(stack.length, 2);
  assert.equal(stack[0].kind, "chat");
  const popped = popClosedView(stack);
  assert.equal(popped?.view.kind, "chat");
  assert.equal(popClosedView([]), null);
  const many = Array.from({ length: 12 }, (_, i) => ({ kind: "chat" as const, threadId: `t${i}`, title: `T${i}`, folder: null }));
  assert.equal(many.reduce((s, v) => pushClosedView(s, v), []).length, 10);
});

test("closedViews: the persisted stack round-trips through localStorage", () => {
  const store = new Map<string, string>();
  const fake = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: fake });
  try {
    rememberClosedView({ kind: "browser", url: "https://example.com", title: "Example" });
    rememberClosedView({ kind: "chat", threadId: "t1", title: "Chat", folder: null });
    assert.equal(takeClosedView()?.kind, "chat");
    assert.equal(takeClosedView()?.kind, "browser");
    assert.equal(takeClosedView(), null);
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

// ---- browser helpers --------------------------------------------------------

test("browser: normalizeUrl adds https, searches plain words, refuses odd schemes", () => {
  assert.equal(normalizeUrl("example.com"), "https://example.com");
  assert.equal(normalizeUrl("https://example.com/a b"), "https://example.com/a b");
  assert.equal(normalizeUrl("  "), null);
  assert.equal(normalizeUrl("what is a webview"), "https://duckduckgo.com/?q=what%20is%20a%20webview");
  assert.equal(normalizeUrl("localhost"), "https://duckduckgo.com/?q=localhost");
  assert.equal(normalizeUrl("file:///etc/passwd"), null);
  assert.equal(isWebUrl("https://example.com"), true);
  assert.equal(isWebUrl("javascript:alert(1)"), false);
  assert.equal(hostOf("https://sub.example.com/path"), "sub.example.com");
});

test("browser: recordHistory dedupes, newest first, capped", () => {
  let entries = recordHistory([], { url: "https://a.example", title: "A", at: 1 });
  entries = recordHistory(entries, { url: "https://b.example", title: "B", at: 2 });
  entries = recordHistory(entries, { url: "https://a.example", title: "A", at: 3 });
  assert.deepEqual(entries.map((e) => e.url), ["https://a.example", "https://b.example"]);
  assert.equal(recordHistory(entries, { url: "file:///x", title: "X", at: 4 }).length, 2);
});

// ---- window bounds -----------------------------------------------------------

test("windowState: fitsWithinDisplays needs full coverage, tolerates a 1px edge", () => {
  const displays = [
    { x: 0, y: 0, width: 1920, height: 1080 },
    { x: 1920, y: 0, width: 1280, height: 1024 },
  ];
  assert.equal(fitsWithinDisplays({ x: 100, y: 100, width: 800, height: 600 }, displays), true);
  // Spanning two adjacent displays is fully covered.
  assert.equal(fitsWithinDisplays({ x: 1900, y: 100, width: 400, height: 600 }, displays), true);
  // A window on an unplugged monitor is not covered.
  assert.equal(fitsWithinDisplays({ x: 4000, y: 100, width: 800, height: 600 }, displays), false);
  // Half off the bottom edge is not covered.
  assert.equal(fitsWithinDisplays({ x: 100, y: 900, width: 800, height: 600 }, displays), false);
  // A window snapped flush to the edge (1px past) still counts.
  assert.equal(fitsWithinDisplays({ x: -1, y: 0, width: 800, height: 600 }, displays), true);
  assert.equal(fitsWithinDisplays({ x: 0, y: 0, width: 0, height: 600 }, displays), false);
  assert.equal(fitsWithinDisplays({ x: 100, y: 100, width: 800, height: 600 }, []), false);
});
