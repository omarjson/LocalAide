// Archived threads: the pure half (a map of thread id → archived time).
// The Svelte tree had no archive handling at all, so this is the whole
// store: archiving hides a thread from the sidebar, it never deletes the
// file, and the Archived threads settings page restores or deletes it.
// Pure helpers, so unit tests can import them under plain Node.

export type ArchivedMap = Record<string, number>;

const STORAGE_KEY = "localaide-archived-threads";

/** Parse stored JSON; anything unexpected counts as nothing archived. */
export function parseArchived(raw: string | null): ArchivedMap {
  try {
    const parsed = JSON.parse(raw ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: ArchivedMap = {};
    for (const [id, at] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof id === "string" && id && Number.isFinite(at as number)) out[id] = at as number;
    }
    return out;
  } catch {
    return {};
  }
}

/** The map after archiving one thread (newest first by time). */
export function archiveIn(map: ArchivedMap, id: string, now = Date.now()): ArchivedMap {
  if (!id) return map;
  return { ...map, [id]: now };
}

/** The map after restoring one thread. */
export function unarchiveIn(map: ArchivedMap, id: string): ArchivedMap {
  if (!id || !(id in map)) return map;
  const { [id]: _removed, ...rest } = map;
  return rest;
}

/** Archived ids, most recently archived first. */
export function archivedIdsSorted(map: ArchivedMap): string[] {
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id);
}

/** Read the stored map. Storage failing counts as nothing archived. */
export function loadArchived(): ArchivedMap {
  try {
    return parseArchived(localStorage.getItem(STORAGE_KEY));
  } catch {
    return {};
  }
}

/** Remember the map. Storage failing is not the chat's problem. */
export function saveArchived(map: ArchivedMap): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Optional; the archive still applies this session.
  }
}
