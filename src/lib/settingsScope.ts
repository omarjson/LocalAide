// Settings scope: a setting resolves globally, or per project when the
// project overrides it. LocalAide has a single environment — there is no
// environment scope here, only the app-wide setting and the per-project
// (folder) override. Pure helpers, so unit tests can import them.
import type { ProjectDefault } from "./projectDefaults";

export type SettingScope = "global" | "project";

/** Where a value comes from: the project override, or the app-wide setting. */
export function scopeOf<T>(projectValue: T | null | undefined): SettingScope {
  return projectValue === null || projectValue === undefined ? "global" : "project";
}

/** Resolve one setting: the project override wins, and the scope says so. */
export function resolveScoped<T>(
  globalValue: T,
  projectValue: T | null | undefined,
): { value: T; scope: SettingScope } {
  const scope = scopeOf(projectValue);
  return { value: scope === "project" ? (projectValue as T) : globalValue, scope };
}

export function scopeLabel(scope: SettingScope): string {
  return scope === "project" ? "Project default" : "App setting";
}

/** Which per-project settings a folder actually overrides, for the scope badges. */
export function projectOverrideSummary(project: ProjectDefault | null): { model: boolean; effort: boolean; systemPrompt: boolean } {
  return {
    model: !!project?.model_key,
    effort: project?.effort !== null && project?.effort !== undefined,
    systemPrompt: !!project?.system_prompt,
  };
}
