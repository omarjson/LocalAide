// App-level keyboard shortcuts with GOAT-style `when` clauses.
//
// GOAT resolves every shortcut through `resolveShortcutCommand`: a key like
// `mod+alt+u` plus a `when` AST (`terminalFocus`, `editableFocus`,
// `!terminalFocus`, `&&`, `||`) evaluated against the focus context of the
// event. LocalAide had the same shortcuts hardcoded as a chain of `if`s in
// App.svelte, so e.g. Cmd+B fired while typing in the composer unless each
// branch remembered its own guard. This module is the one place that knows
// the table, the matching, and the context — the shell, the native menu and
// the tests all read it.
//
// Kept free of Svelte runes and browser globals so plain Node unit tests
// can exercise it (this repo runs `node --test` without a build step).

/** What a shortcut's `when` clause can ask about. */
export type ShortcutContext = {
  /** Focus is in an input, textarea, select, or contenteditable. */
  editableFocus: boolean;
  /** The command palette is open. */
  commandPaletteOpen: boolean;
  /** Any modal dialog is open (help, search, compare, update, legal). */
  modalOpen: boolean;
  /** Focus is inside the in-app browser's webview. */
  browserFocus: boolean;
  /** Focus is in a terminal. LocalAide has no terminal; always false, kept
      so clauses copied from GOAT (`!terminalFocus`) evaluate as written. */
  terminalFocus: boolean;
};

export const emptyShortcutContext = (): ShortcutContext => ({
  editableFocus: false,
  commandPaletteOpen: false,
  modalOpen: false,
  browserFocus: false,
  terminalFocus: false,
});

/** Context terms a `when` clause may name. */
const KNOWN_TERMS = [
  "editableFocus",
  "commandPaletteOpen",
  "modalOpen",
  "browserFocus",
  "terminalFocus",
] as const;

type Term = (typeof KNOWN_TERMS)[number];

const isKnownTerm = (word: string): word is Term =>
  (KNOWN_TERMS as readonly string[]).includes(word);

// ---- `when` parsing -------------------------------------------------------
// Grammar: or := and ("||" and)* ; and := unary ("&&" unary)* ;
// unary := "!" unary | primary ; primary := term | "(" or ")".

type WhenNode =
  | { kind: "term"; term: Term }
  | { kind: "not"; inner: WhenNode }
  | { kind: "and"; left: WhenNode; right: WhenNode }
  | { kind: "or"; left: WhenNode; right: WhenNode };

const TOKEN = /(!|&&|\|\||\(|\)|[A-Za-z][A-Za-z0-9]*)/g;

/** Parses a `when` clause. An empty clause is always true; an unknown term
    or a syntax error parses to a node that is always false, so a typo can
    only disable a shortcut, never fire it in the wrong place. */
export function parseWhen(when: string | undefined): WhenNode | null {
  const text = (when ?? "").trim();
  if (!text) return null;
  const tokens = [...text.matchAll(TOKEN)].map((m) => m[0]);
  if (tokens.join("") !== text.replace(/\s+/g, "")) return { kind: "term", term: "terminalFocus" };
  let pos = 0;
  const peek = (): string | undefined => tokens[pos];
  const next = (): string | undefined => tokens[pos++];
  const parseOr = (): WhenNode | null => {
    let left = parseAnd();
    if (!left) return null;
    while (peek() === "||") {
      next();
      const right = parseAnd();
      if (!right) return null;
      left = { kind: "or", left, right };
    }
    return left;
  };
  const parseAnd = (): WhenNode | null => {
    let left = parseUnary();
    if (!left) return null;
    while (peek() === "&&") {
      next();
      const right = parseUnary();
      if (!right) return null;
      left = { kind: "and", left, right };
    }
    return left;
  };
  const parseUnary = (): WhenNode | null => {
    if (peek() === "!") {
      next();
      const inner = parseUnary();
      return inner ? { kind: "not", inner } : null;
    }
    return parsePrimary();
  };
  const parsePrimary = (): WhenNode | null => {
    const token = next();
    if (token === "(") {
      const inner = parseOr();
      if (!inner || next() !== ")") return null;
      return inner;
    }
    if (token && isKnownTerm(token)) return { kind: "term", term: token };
    return null;
  };
  const node = parseOr();
  if (!node || pos !== tokens.length) return { kind: "term", term: "terminalFocus" };
  return node;
}

function evalWhen(node: WhenNode, context: ShortcutContext): boolean {
  switch (node.kind) {
    case "term":
      return context[node.term];
    case "not":
      return !evalWhen(node.inner, context);
    case "and":
      return evalWhen(node.left, context) && evalWhen(node.right, context);
    case "or":
      return evalWhen(node.left, context) || evalWhen(node.right, context);
  }
}

/** Evaluates a `when` clause string against a context. Empty means true. */
export function whenMatches(when: string | undefined, context: ShortcutContext): boolean {
  const node = parseWhen(when);
  if (!node) return true;
  return evalWhen(node, context);
}

// ---- Key matching ---------------------------------------------------------

const MODIFIERS = ["mod", "alt", "shift"] as const;

/** Normalizes a shortcut key (`Mod+Alt+U`, `mod+shift+t`, `mod+[`, `mod++`)
    to canonical `mod+alt+u` form: modifiers first in mod/alt/shift order,
    the key lowercased. The `+` key itself is written `mod++`, so modifiers
    are consumed as a prefix instead of splitting on `+` (which would
    swallow the key). */
export function normalizeKey(key: string): string {
  const lower = key.toLowerCase().trim();
  const mods: string[] = [];
  let rest = lower;
  for (;;) {
    const match = /^(mod|ctrl|alt|shift)\+/.exec(rest);
    if (!match) break;
    // `ctrl` is the same physical key `mod` stands for here.
    mods.push(match[1] === "ctrl" ? "mod" : match[1]);
    rest = rest.slice(match[0].length);
  }
  const ordered = (MODIFIERS as readonly string[]).filter((m) => mods.includes(m));
  return [...ordered, rest].filter(Boolean).join("+");
}

export type KeyEventLike = {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
};

/** The normalized key for a keyboard event: `mod` stands for Cmd on macOS
    and Ctrl elsewhere, exactly as GOAT's `mod` does. */
export function eventKey(event: KeyEventLike): string {
  const parts: string[] = [];
  if (event.metaKey || event.ctrlKey) parts.push("mod");
  if (event.altKey) parts.push("alt");
  if (event.shiftKey) parts.push("shift");
  const key = event.key.toLowerCase();
  // Shifted punctuation already carries the shift in `key` (e.g. "?" is
  // shift+"/", "+" is shift+"="); the table writes those as the bare
  // character, so drop the shift modifier for single non-letter keys.
  if (event.shiftKey && key.length === 1 && !/[a-z0-9]/.test(key)) parts.pop();
  parts.push(key);
  return parts.join("+");
}

// ---- The table ------------------------------------------------------------

export type ShortcutCommand = {
  id: string;
  key: string;
  /** GOAT-style `when` clause; empty means the shortcut always fires. */
  when?: string;
  label: string;
};

/**
 * The app-level shortcuts. These are the bindings the shell owns; chat-local
 * ones (Cmd+F find, Cmd+Shift+M model picker, Cmd+T effort) live in the
 * chat screen and are untouched. `when` mirrors GOAT's defaults where they
 * exist: `mod+k` is `!terminalFocus` there, `mod+[` / `mod+]` are
 * `!terminalFocus`, and `mod+shift+t` reopens a closed view.
 */
export const DEFAULT_SHORTCUTS: readonly ShortcutCommand[] = [
  { id: "commandPalette.toggle", key: "mod+k", when: "!terminalFocus", label: "Command palette" },
  { id: "sidebar.toggle", key: "mod+b", when: "!editableFocus", label: "Show or hide the sidebar" },
  { id: "sidebar.toggleActivity", key: "mod+alt+u", when: "!editableFocus", label: "Sidebar activity view" },
  { id: "chat.new", key: "mod+n", label: "New chat" },
  { id: "view.reopenClosed", key: "mod+shift+t", when: "!editableFocus", label: "Reopen the last closed tab" },
  { id: "navigation.back", key: "mod+[", when: "!editableFocus", label: "Go back" },
  { id: "navigation.forward", key: "mod+]", when: "!editableFocus", label: "Go forward" },
  { id: "browser.open", key: "mod+alt+b", label: "Open in-app browser" },
  { id: "tab.closeActive", key: "mod+w", when: "!editableFocus", label: "Close the active tab" },
  { id: "settings.open", key: "mod+,", label: "Settings" },
  { id: "zoom.in", key: "mod+=", label: "Interface scale — bigger" },
  { id: "zoom.in", key: "mod++", label: "Interface scale — bigger" },
  { id: "zoom.out", key: "mod+-", label: "Interface scale — smaller" },
  { id: "zoom.reset", key: "mod+0", label: "Interface scale — reset" },
  { id: "search.focus", key: "/", when: "!editableFocus", label: "Focus search" },
  { id: "help.toggle", key: "?", when: "!editableFocus", label: "Keyboard shortcuts" },
];

/**
 * Resolves a keyboard event to the first shortcut whose key matches and
 * whose `when` clause holds in this context, or null. The screen-number
 * shortcuts (Mod+1..8) are resolved separately by the caller through
 * `screenForKey`, because they come from the screen registry.
 */
export function resolveShortcutCommand(
  event: KeyEventLike,
  commands: readonly ShortcutCommand[],
  context: ShortcutContext,
): ShortcutCommand | null {
  const pressed = eventKey(event);
  for (const command of commands) {
    if (normalizeKey(command.key) !== pressed) continue;
    if (!whenMatches(command.when, context)) continue;
    return command;
  }
  return null;
}
