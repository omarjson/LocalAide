// Pure helpers for the in-app browser: turning address-bar text into a URL
// and keeping the visited-history list tidy.
//
// Kept free of Svelte runes and browser globals so plain Node unit tests
// can exercise it.

/** True for URLs the browser surface may load. */
export function isWebUrl(url: string): boolean {
  return /^https?:\/\/[^/]+/i.test(url.trim());
}

/**
 * Turns what the user typed in the address bar into a URL, or null when
 * there is nothing to open. A bare host gets `https://`; text with spaces
 * (or no dot and no scheme) is treated as a search, like a browser's
 * address bar.
 */
export function normalizeUrl(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  if (/\s/.test(text) || !text.includes(".")) {
    return `https://duckduckgo.com/?q=${encodeURIComponent(text)}`;
  }
  return `https://${text}`;
}

/** The host shown for a tab, falling back to the raw URL when unparseable. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export type BrowserHistoryEntry = {
  url: string;
  title: string;
  /** Epoch ms of the visit. */
  at: number;
};

/** Records a visit: the URL moves to the front, duplicates collapse, the
    list is capped. Navigating within a page (same URL) is not a new visit. */
export function recordHistory(
  entries: readonly BrowserHistoryEntry[],
  entry: BrowserHistoryEntry,
  max: number = 100,
): BrowserHistoryEntry[] {
  if (!isWebUrl(entry.url)) return [...entries];
  return [entry, ...entries.filter((e) => e.url !== entry.url)].slice(0, Math.max(1, max));
}
