// @ mentions in the composer: @model, @skill, @path, @thread. The trigger
// is an "@" at the start or after whitespace, followed by word characters;
// the menu lists what matches, grouped by kind, and picking one does the
// kind's thing (switch model, insert a skill, attach a file, quote a chat).
import type { ChatThread, ContextFileHit, ModelChoice, Skill } from "./api/bindings";

export type MentionKind = "model" | "skill" | "path" | "thread";

export interface MentionItem {
  kind: MentionKind;
  /** Model key, skill path, file path, or thread id. */
  id: string;
  label: string;
  hint: string;
}

export interface MentionTrigger {
  /** Index of the "@" in the input. */
  start: number;
  /** The text after "@" up to the cursor, lower-cased for matching. */
  query: string;
}

const TRIGGER_CHAR = /[\p{L}\p{N}_.\-/ ]/u;

/**
 * The "@" mention being typed at `cursor`, or null. Only the "@" directly
 * before the cursor counts, and only when it starts the line or follows
 * whitespace; a "@" inside a word or an email address does not trigger.
 */
export function mentionTrigger(input: string, cursor: number): MentionTrigger | null {
  const at = input.lastIndexOf("@", cursor - 1);
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(input[at - 1])) return null;
  const query = input.slice(at + 1, cursor);
  if (query.includes("\n") || ![...query].every((ch) => TRIGGER_CHAR.test(ch))) return null;
  return { start: at, query: query.trim().toLowerCase() };
}

export interface MentionSources {
  models?: ModelChoice[];
  skills?: Skill[];
  files?: ContextFileHit[];
  threads?: ChatThread[];
}

/** Most items the menu lists per kind, so one kind cannot crowd out the rest. */
export const MAX_MENTION_ITEMS_PER_KIND = 4;
/** Most items the menu lists in total. */
export const MAX_MENTION_ITEMS = 8;

const matches = (hay: string, q: string): boolean => !q || hay.toLowerCase().includes(q);

const rank = (label: string, q: string): number => {
  if (!q) return 0;
  const lower = label.toLowerCase();
  if (lower === q) return 0;
  if (lower.startsWith(q)) return 1;
  return 2;
};

/**
 * What the "@" menu shows for this query: models, skills, workspace
 * files and saved chats that match, in that order, best matches first
 * within each kind.
 */
export function mentionItems(query: string, sources: MentionSources): MentionItem[] {
  const q = query.trim().toLowerCase();
  const take = <T>(list: T[] | undefined, toItem: (item: T) => MentionItem | null): MentionItem[] =>
    (list ?? [])
      .map(toItem)
      .filter((item): item is MentionItem => item !== null)
      .sort((a, b) => rank(a.label, q) - rank(b.label, q))
      .slice(0, MAX_MENTION_ITEMS_PER_KIND);
  const models = take(sources.models, (m) =>
    matches(`${m.name} ${m.model} ${m.provider_label}`, q)
      ? { kind: "model", id: m.key, label: m.name, hint: m.provider_label }
      : null,
  );
  const skills = take(sources.skills, (s) =>
    matches(`${s.name} ${s.description}`, q)
      ? { kind: "skill", id: s.path, label: `/${s.name}`, hint: s.description || "Saved skill" }
      : null,
  );
  const files = take(sources.files, (f) =>
    matches(f.path, q) ? { kind: "path", id: f.path, label: f.path.split("/").pop() ?? f.path, hint: f.path } : null,
  );
  const threads = take(sources.threads, (t) =>
    matches(t.title, q)
      ? { kind: "thread", id: t.id, label: t.title || "Untitled", hint: `${t.message_count} messages` }
      : null,
  );
  return [...models, ...skills, ...files, ...threads].slice(0, MAX_MENTION_ITEMS);
}

/** Kind headings for the menu, in display order. */
export const MENTION_KIND_LABELS: Record<MentionKind, string> = {
  model: "Models",
  skill: "Skills",
  path: "Files",
  thread: "Chats",
};
