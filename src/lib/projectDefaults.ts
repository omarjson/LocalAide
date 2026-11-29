// Per-project defaults: the model (and effort) a project folder's new
// chats start on. A project is a chat folder on disk; a plain chat has no
// folder and keeps the app-wide last-used model. Pure helpers, so they can
// be tested.
export interface ProjectDefault {
  model_key: string;
  /** null = the model's own default rung. */
  effort: string | null;
}

export const PROJECT_DEFAULTS_KEY = "localaide-project-defaults";

/** Read all saved project defaults; anything unexpected counts as none. */
export function loadProjectDefaults(): Record<string, ProjectDefault> {
  try {
    const parsed = JSON.parse(localStorage.getItem(PROJECT_DEFAULTS_KEY) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, ProjectDefault> = {};
    for (const [folder, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof folder !== "string" || !folder) continue;
      if (!value || typeof value !== "object") continue;
      const entry = value as Record<string, unknown>;
      if (typeof entry.model_key !== "string" || !entry.model_key) continue;
      out[folder] = {
        model_key: entry.model_key,
        effort: typeof entry.effort === "string" && entry.effort ? entry.effort : null,
      };
    }
    return out;
  } catch {
    return {};
  }
}

/** Remember the project defaults. Storage failing is not the chat's problem. */
export function saveProjectDefaults(all: Record<string, ProjectDefault>): void {
  try {
    localStorage.setItem(PROJECT_DEFAULTS_KEY, JSON.stringify(all));
  } catch {
    // Optional; the defaults still apply this session.
  }
}

/** The default for one folder, or null when the folder has none. */
export function defaultFor(all: Record<string, ProjectDefault>, folder: string | null): ProjectDefault | null {
  if (!folder) return null;
  return all[folder] ?? null;
}

/** The map after setting one folder's default. */
export function setProjectDefault(
  all: Record<string, ProjectDefault>,
  folder: string,
  modelKey: string,
  effort: string | null,
): Record<string, ProjectDefault> {
  if (!folder || !modelKey) return all;
  return { ...all, [folder]: { model_key: modelKey, effort } };
}

/** The map after clearing one folder's default. */
export function clearProjectDefault(all: Record<string, ProjectDefault>, folder: string): Record<string, ProjectDefault> {
  if (!folder || !all[folder]) return all;
  const { [folder]: _removed, ...rest } = all;
  return rest;
}
