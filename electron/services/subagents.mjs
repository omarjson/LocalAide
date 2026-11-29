// Running subagents: the live registry chat.mjs records into while a
// `subagent` tool call runs, and the promote that turns a finished child
// into a top-level thread. In-memory only — a restart clears the list,
// which is honest: a subagent cannot outlive its parent turn.
// (Slice 6, row 16 — GOAT's FleetSubagents / FleetCloudAgents.)

import { saveThread } from "./threads.mjs";

const live = new Map();

export function subagentStart({ id, parentThreadId, title, task }) {
  live.set(id, {
    id,
    parent_thread_id: parentThreadId ?? null,
    title: String(title ?? "Subagent"),
    task: String(task ?? ""),
    status: "running",
    started_at: Math.floor(Date.now() / 1000),
    finished_at: null,
    summary: null,
    output: null,
  });
  return live.get(id);
}

export function subagentStep(id, step) {
  const row = live.get(id);
  if (row) row.summary = String(step ?? "");
  return row ?? null;
}

export function subagentFinish(id, { summary, output, ok = true } = {}) {
  const row = live.get(id);
  if (!row) return null;
  row.status = ok ? "done" : "failed";
  row.finished_at = Math.floor(Date.now() / 1000);
  row.summary = summary ?? row.summary;
  row.output = output ?? null;
  return row;
}

export function listSubagents() {
  return [...live.values()].sort((a, b) => b.started_at - a.started_at);
}

/** Promote a finished child to a top-level thread (task + report). */
export function subagentPromote(id) {
  const row = live.get(id);
  if (!row) throw new Error("That subagent is no longer listed.");
  if (row.status === "running") throw new Error("Wait for the subagent to finish before promoting it.");
  const threadId = `thread_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0")}`;
  saveThread({
    threadId,
    title: row.title,
    systemPrompt: null,
    messages: [
      { role: "user", content: row.task || row.title, ts: Date.now() },
      { role: "assistant", content: row.output || row.summary || "The subagent finished with nothing to report.", ts: Date.now() },
    ],
    folder: null,
  });
  live.delete(id);
  return { thread_id: threadId, title: row.title };
}
