// Helpers for the running-goal bar above the composer. Pure: no Svelte,
// no API client, so the plain Node unit tests can exercise them.

/** Steps a fresh chat goal gets when the user does not name a budget. */
export const DEFAULT_GOAL_BUDGET = 12;

/**
 * Read a goal objective out of a sent message. "/goal <objective>" and the
 * "My goal is: <objective>" text the /goal slash command inserts both start
 * a goal; anything else returns null.
 */
export function parseGoalCommand(text: string): string | null {
  const clean = (text ?? "").trim();
  const slash = /^\/goal\s+(.+)$/is.exec(clean);
  if (slash) return slash[1].trim() || null;
  const mine = /^my goal is:\s+(.+)$/is.exec(clean);
  if (mine) return mine[1].trim() || null;
  return null;
}

/** Elapsed time as "12s", "3m 04s" or "1h 02m". */
export function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Token count with thousands separators, e.g. "1,234 tokens". */
export function formatTokens(n: number): string {
  return `${Math.max(0, Math.round(n)).toLocaleString("en-US")} tokens`;
}
