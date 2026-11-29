// Screen navigation history: Mod+[ / Mod+] move back and forward between
// screens, like GOAT's `navigation.back` / `navigation.forward`.
//
// Pure and immutable: every function returns a new history, so the shell
// owns the $state and the tests own the assertions.

export type NavHistory = {
  /** Screens visited, oldest first. */
  entries: string[];
  /** Index of the screen currently shown. */
  index: number;
};

export function createNavHistory(first: string | null = null): NavHistory {
  return first ? { entries: [first], index: 0 } : { entries: [], index: -1 };
}

/** Records a visit. A repeat of the current screen is not a new entry, and
    visiting from the middle of the stack drops the forward entries. */
export function navPush(history: NavHistory, screen: string): NavHistory {
  const current = history.entries[history.index];
  if (current === screen) return history;
  const entries = [...history.entries.slice(0, history.index + 1), screen];
  return { entries, index: entries.length - 1 };
}

/** Steps back, or null when already at the oldest entry. */
export function navBack(history: NavHistory): { history: NavHistory; screen: string } | null {
  if (history.index <= 0) return null;
  const next = { entries: history.entries, index: history.index - 1 };
  return { history: next, screen: next.entries[next.index] };
}

/** Steps forward, or null when already at the newest entry. */
export function navForward(history: NavHistory): { history: NavHistory; screen: string } | null {
  if (history.index >= history.entries.length - 1) return null;
  const next = { entries: history.entries, index: history.index + 1 };
  return { history: next, screen: next.entries[next.index] };
}
