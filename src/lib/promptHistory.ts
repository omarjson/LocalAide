// Prompt history: the prompts this computer sent, newest last, kept in
// local storage. Up recalls the previous prompt into the composer, Down
// walks back toward the draft; typing or sending leaves history behind.

export const PROMPT_HISTORY_KEY = "localaide-prompt-history";
export const MAX_PROMPT_HISTORY = 100;

/** The saved prompts, oldest first. Empty when storage is unavailable. */
export function loadPromptHistory(): string[] {
  try {
    const saved = JSON.parse(localStorage.getItem(PROMPT_HISTORY_KEY) ?? "[]") as unknown;
    return Array.isArray(saved) ? saved.filter((v): v is string => typeof v === "string").slice(-MAX_PROMPT_HISTORY) : [];
  } catch {
    return [];
  }
}

/** Records a sent prompt; a repeat of the last one is not stored twice. */
export function pushPromptHistory(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return loadPromptHistory();
  const items = loadPromptHistory();
  if (items.at(-1) !== trimmed) {
    items.push(trimmed);
    if (items.length > MAX_PROMPT_HISTORY) items.splice(0, items.length - MAX_PROMPT_HISTORY);
  }
  try {
    localStorage.setItem(PROMPT_HISTORY_KEY, JSON.stringify(items));
  } catch {
    // Storage full or unavailable: history is a nicety, not a promise.
  }
  return items;
}

/**
 * Where Up/Down has walked to: -1 means the draft, otherwise the index
 * into the history list. `draft` is the text that was in the box when
 * the walk started, restored when the walk runs past the newest prompt.
 */
export interface HistoryWalk {
  index: number;
  draft: string;
}

/** One step older; returns the text to show and the new walk state. */
export function historyUp(items: string[], walk: HistoryWalk, current: string): { text: string; walk: HistoryWalk } {
  if (items.length === 0) return { text: current, walk };
  const draft = walk.index === -1 ? current : walk.draft;
  const index = walk.index === -1 ? items.length - 1 : Math.max(0, walk.index - 1);
  return { text: items[index], walk: { index, draft } };
}

/** One step newer; past the newest prompt the draft comes back. */
export function historyDown(items: string[], walk: HistoryWalk): { text: string; walk: HistoryWalk } {
  if (walk.index === -1) return { text: walk.draft, walk };
  const index = walk.index + 1;
  if (index >= items.length) return { text: walk.draft, walk: { index: -1, draft: "" } };
  return { text: items[index], walk: { index, draft: walk.draft } };
}
