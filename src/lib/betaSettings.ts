// Beta settings: the pure half (types, defaults, validation). The live
// store lives in beta.svelte.ts; this file has no runes so unit tests can
// import it under plain Node.
import type { BetaSettings, ToolCallVisibility } from "./api/bindings";

export const DEFAULT_BETA: BetaSettings = {
  working_shelf: false,
  tool_call_visibility: "showAll",
  guest_links_enabled: false,
};

export const TOOL_CALL_VISIBILITIES: { value: ToolCallVisibility; label: string; hint: string }[] = [
  { value: "showAll", label: "Show all", hint: "Every tool call shows in the transcript." },
  { value: "hideSuccessful", label: "Hide successful", hint: "Calls that fail still show; clean runs stay out of the way." },
  { value: "hideAll", label: "Hide all", hint: "No tool calls show. Approvals, questions and errors always show." },
  { value: "zen", label: "Zen", hint: "Hides tool calls and the agent's in-between messages; only final answers show." },
];

export function isToolCallVisibility(value: unknown): value is ToolCallVisibility {
  return (
    value === "showAll" || value === "hideSuccessful" || value === "hideAll" || value === "zen"
  );
}

/** The stored value, or the default when it is missing or unknown. */
export function normalizeBetaSettings(input: unknown): BetaSettings {
  const value = (input ?? {}) as Partial<BetaSettings>;
  return {
    working_shelf: value.working_shelf === true,
    tool_call_visibility: isToolCallVisibility(value.tool_call_visibility)
      ? value.tool_call_visibility
      : "showAll",
    guest_links_enabled: value.guest_links_enabled === true,
  };
}

/** Whether one tool-call part shows under a visibility setting.
 *  Approvals always show: hiding a call that needs an answer would strand it. */
export function toolPartVisible(
  visibility: ToolCallVisibility,
  status: string,
  needsApproval: boolean,
): boolean {
  if (needsApproval) return true;
  if (visibility === "showAll") return true;
  if (visibility === "hideAll" || visibility === "zen") return false;
  return status !== "done";
}

/** Whether a reasoning/todo part shows: only Zen hides the in-between work. */
export function betweenPartVisible(visibility: ToolCallVisibility): boolean {
  return visibility !== "zen";
}
