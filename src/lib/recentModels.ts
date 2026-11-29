// Recent models: the picker key of each model the user picked, most
// recent first, kept across sessions. Pure list helpers, so they can be
// tested; the storage wrapper lives at the bottom.
import type { ModelChoice, ModelChoices } from "./api/bindings";

export const RECENT_MODELS_KEY = "localaide-recent-models";
/** Most models the recents section lists. */
export const MAX_RECENT_MODELS = 8;

/** Read the saved recents; anything unexpected counts as none. */
export function loadRecentModels(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(RECENT_MODELS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((k): k is string => typeof k === "string" && k.length > 0).slice(0, MAX_RECENT_MODELS);
  } catch {
    return [];
  }
}

/** The list after picking `key`: it moves to the front, capped. */
export function recordRecentModel(keys: string[], key: string): string[] {
  return [key, ...keys.filter((k) => k !== key)].slice(0, MAX_RECENT_MODELS);
}

/** Remember the recents. Storage failing is not the picker's problem. */
export function saveRecentModels(keys: string[]): void {
  try {
    localStorage.setItem(RECENT_MODELS_KEY, JSON.stringify(keys.slice(0, MAX_RECENT_MODELS)));
  } catch {
    // Optional; the picker still works this session.
  }
}

/**
 * The saved recents that are still listed, in recency order. A model that
 * was removed (or whose provider was deleted) drops out silently.
 */
export function recentModels(choices: ModelChoices | null, keys: string[]): ModelChoice[] {
  if (!choices) return [];
  const byKey = new Map(choices.models.map((m) => [m.key, m]));
  const out: ModelChoice[] = [];
  for (const key of keys) {
    const found = byKey.get(key);
    if (found && !out.some((m) => m.key === key)) out.push(found);
  }
  return out;
}
