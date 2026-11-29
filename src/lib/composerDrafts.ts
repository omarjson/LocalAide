// Per-thread composer drafts: what was typed but not sent survives a tab
// switch and a restart. The key is the thread id once the chat has one,
// otherwise the tab key, so an unsent draft in a fresh chat is not lost
// to another chat's draft.
export const DRAFT_KEY_PREFIX = "localaide-draft:";

export const draftKey = (threadId: string | null | undefined, tabKey: string | null | undefined): string =>
  `${DRAFT_KEY_PREFIX}${threadId ?? `tab:${tabKey ?? "new"}`}`;

export function loadDraft(key: string): string {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function saveDraft(key: string, text: string): void {
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    // Storage full or unavailable: drafts are a nicety, not a promise.
  }
}

export function clearDraft(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // Already gone or unavailable.
  }
}
