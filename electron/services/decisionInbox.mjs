// Slice 8: the decision inbox store.
// Kinds follow GOAT's decisionInbox.ts: approval / user_input / decision /
// handoff. Live tool approvals are NOT stored here — they live in chat.mjs
// (listPendingApprovals) and the inbox merges them in at read time, so an
// approval answered in the inbox resolves the same waiting turn as one
// answered in chat. The stored kinds are durable: a user-input question the
// model asked with ask_user, a durable decision, or an approval handed off
// from a subagent or a parent thread. Answering one appends the answer to
// its thread as a user message, so the next turn sees it; it does not
// resurrect a turn that already moved on, and the UI says so.

import { AppError } from "../core/errors.mjs";
import { get, all, run } from "../core/db.mjs";
import { validateDecisionItem } from "./slice8.mjs";
import { appendMessage } from "./threads.mjs";

const bad = (message) => { throw AppError.invalidInput(message); };
const nowSecs = () => Math.floor(Date.now() / 1000);

function rowToItem(row) {
  if (!row) return null;
  let options = [];
  try { options = JSON.parse(row.options ?? "[]"); } catch { options = []; }
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    detail: row.detail ?? "",
    options: Array.isArray(options) ? options : [],
    thread_id: row.thread_id ?? null,
    parent_thread_id: row.parent_thread_id ?? null,
    source: row.source ?? null,
    routed_to: row.routed_to ?? null,
    status: row.status,
    answer: row.answer ?? null,
    deadline_at: row.deadline_at ?? null,
    created_at: row.created_at,
    answered_at: row.answered_at ?? null,
  };
}

/** Create a stored inbox item (question, durable decision or handoff). */
export function createDecisionItem(input) {
  const item = validateDecisionItem(input);
  run(
    `INSERT INTO decision_items (id, kind, title, detail, options, thread_id, parent_thread_id, source, routed_to, status, answer, deadline_at, created_at, answered_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, ?, NULL)`,
    item.id, item.kind, item.title, item.detail, JSON.stringify(item.options), item.thread_id, item.parent_thread_id, item.source, item.routed_to, item.deadline_at, item.created_at,
  );
  return item;
}

/** Pending first, then answered — the inbox reads this plus live approvals. */
export function listDecisionItems() {
  const rows = all(
    `SELECT * FROM decision_items ORDER BY
     CASE WHEN status = 'pending' THEN 0 ELSE 1 END,
     created_at DESC LIMIT 200`,
  );
  return rows.map(rowToItem);
}

/** Answer a stored item. The answer is appended to its thread, if any. */
export function answerDecisionItem(id, answer) {
  const clean = typeof answer === "string" ? answer.trim() : "";
  if (!clean || clean.length > 2000) bad("Write the answer first (up to 2000 characters).");
  const row = get(`SELECT * FROM decision_items WHERE id = ?`, String(id ?? ""));
  if (!row) throw AppError.notFound("That decision is no longer in the inbox.");
  if (row.status !== "pending") bad("That decision was already answered.");
  const at = nowSecs();
  run(`UPDATE decision_items SET status = 'answered', answer = ?, answered_at = ? WHERE id = ?`, clean, at, row.id);
  const item = rowToItem({ ...row, status: "answered", answer: clean, answered_at: at });
  const threadId = row.parent_thread_id || row.thread_id;
  if (threadId) {
    const prefix = row.kind === "handoff"
      ? `Decision handed off from ${row.source ?? "a subagent"} — answered in the inbox`
      : row.kind === "decision"
        ? `Durable decision — answered in the inbox`
        : `Question — answered in the inbox`;
    appendMessage(threadId, {
      role: "user",
      content: `${prefix}:\n${row.title}\nAnswer: ${clean}`,
      ts: Date.now(),
    });
  }
  return item;
}

/** Clear answered history (pending items are never cleared). */
export function clearAnsweredDecisions() {
  run(`DELETE FROM decision_items WHERE status = 'answered'`);
  return listDecisionItems();
}
