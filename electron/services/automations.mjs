// Automations: saved prompts that run on a schedule or on demand, with a
// history of runs. All state lives in the library database's automations
// and automation_runs tables. Ported from services/automations.rs.

import crypto from "node:crypto";
import { AppError } from "../core/errors.mjs";
import { get, all, run } from "../core/db.mjs";
import { emitEvent } from "../core/channels.mjs";
import { quickAnswer, resolveTarget } from "./chat.mjs";
import { log } from "../core/log.mjs";

/** Automations running right now, so a schedule and Run now never overlap. */
const runningNow = new Set();

const rowToAutomation = (row) => ({
  id: row.id,
  name: row.name,
  prompt: row.prompt,
  kind: row.kind,
  hour: row.hour ?? null,
  minute: row.minute ?? null,
  interval_minutes: row.interval_minutes ?? null,
  enabled: row.enabled === 1,
  created_at: row.created_at,
  last_run_at: row.last_run_at ?? null,
  // Slice 6: the thread this automation belongs to ("" = unbound), and the
  // "webhook" kind, which never runs on a schedule — only on a signed POST.
  thread_id: row.thread_id ?? "",
});

const rowToRun = (row) => ({
  automation_id: row.automation_id,
  name: row.name,
  at: row.at,
  ok: row.ok === 1,
  answer: row.answer,
  ms: row.ms,
});

function validName(name) {
  const clean = String(name ?? "").trim();
  if (!clean) throw AppError.invalidInput("Give the automation a name.");
  if (clean.length > 80) throw AppError.invalidInput("Keep the name under 80 characters.");
  return clean;
}

/** Validates kind/hour/minute/interval, as the Rust save did. */
function validateShape(a) {
  if (a.kind === "webhook") {
    // A webhook automation never runs on a schedule; the trigger fires it.
    return;
  }
  if (a.kind === "daily") {
    if (!Number.isInteger(a.hour) || a.hour < 0 || a.hour > 23) {
      throw AppError.invalidInput("A daily automation needs an hour of the day (0–23).");
    }
    if (!Number.isInteger(a.minute) || a.minute < 0 || a.minute > 59) {
      throw AppError.invalidInput("A daily automation needs a minute (0–59).");
    }
  } else if (a.kind === "hourly") {
    if (!Number.isInteger(a.minute) || a.minute < 0 || a.minute > 59) {
      throw AppError.invalidInput("An hourly automation needs a minute (0–59).");
    }
  } else if (a.kind === "every") {
    if (!Number.isInteger(a.interval_minutes) || a.interval_minutes < 5 || a.interval_minutes > 1440) {
      throw AppError.invalidInput("The interval must be between 5 minutes and a day.");
    }
  } else {
    throw AppError.invalidInput("Automations are daily, hourly, every-N-minutes, or webhook.");
  }
}

function state() {
  const automations = all(`SELECT * FROM automations ORDER BY created_at ASC`).map(rowToAutomation);
  const runs = all(`SELECT * FROM automation_runs ORDER BY at DESC LIMIT 50`).map(rowToRun);
  return { automations, runs };
}

export function automationsList() {
  return state();
}

/** Add or update one automation, then report the new state. */
export function automationsSave(automation) {
  const a = automation ?? {};
  const name = validName(a.name);
  const kind = String(a.kind ?? "");
  const shape = {
    kind,
    hour: a.hour ?? null,
    minute: a.minute ?? null,
    interval_minutes: a.interval_minutes ?? null,
  };
  validateShape(shape);
  const prompt = String(a.prompt ?? "").trim();
  if (!prompt) throw AppError.invalidInput("Write the prompt the automation sends.");
  const threadId = typeof a.thread_id === "string" ? a.thread_id.slice(0, 64) : "";
  const now = Math.floor(Date.now() / 1000);
  const id = a.id && typeof a.id === "string" ? a.id : `auto_${crypto.randomUUID().slice(0, 8)}`;
  run(
    `INSERT INTO automations (id, name, prompt, kind, hour, minute, interval_minutes, enabled, created_at, last_run_at, thread_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       name = excluded.name, prompt = excluded.prompt, kind = excluded.kind,
       hour = excluded.hour, minute = excluded.minute, interval_minutes = excluded.interval_minutes,
       enabled = excluded.enabled, thread_id = excluded.thread_id`,
    id, name, prompt, kind, shape.hour, shape.minute, shape.interval_minutes, a.enabled === false ? 0 : 1, now, null, threadId,
  );
  emitEvent("automations-changed", null);
  return state();
}

export function automationsDelete(id) {
  run(`DELETE FROM automations WHERE id = ?`, String(id));
  run(`DELETE FROM automation_runs WHERE automation_id = ?`, String(id));
  emitEvent("automations-changed", null);
  return state();
}

/** One automation row, or null. Slice 6's webhooks and bots read this. */
export function getAutomation(id) {
  const row = get(`SELECT * FROM automations WHERE id = ?`, String(id));
  return row ? rowToAutomation(row) : null;
}

/** Record a run from outside automationsRunNow (webhook triggers). */
export function recordAutomationRun(id, ok, answer, ms) {
  const row = get(`SELECT * FROM automations WHERE id = ?`, String(id));
  if (!row) return;
  run(
    `INSERT INTO automation_runs (automation_id, name, at, ok, answer, ms) VALUES (?, ?, ?, ?, ?, ?)`,
    row.id, row.name, Math.floor(Date.now() / 1000), ok ? 1 : 0, String(answer ?? "").slice(0, 4000), Math.max(0, Math.round(ms ?? 0)),
  );
  run(`UPDATE automations SET last_run_at = ? WHERE id = ?`, Math.floor(Date.now() / 1000), row.id);
  emitEvent("automations-changed", null);
}

/** Run one automation now, through whatever model chat would use. */
export async function automationsRunNow(id) {
  const row = get(`SELECT * FROM automations WHERE id = ?`, String(id));
  if (!row) throw AppError.invalidInput("That automation was deleted.");
  if (runningNow.has(row.id)) throw AppError.invalidInput("That automation is already running.");
  runningNow.add(row.id);
  try {
    return await runOnce(row);
  } finally {
    runningNow.delete(row.id);
  }
}

async function runOnce(row) {
  const started = Date.now();
  let ok = true;
  let answer = "";
  try {
    answer = await quickAnswer(row.prompt, { maxTokens: 1200 });
    if (!answer) {
      ok = false;
      answer = "The model gave no answer back.";
    }
  } catch (e) {
    ok = false;
    answer = e?.message ?? String(e);
  }
  run(
    `INSERT INTO automation_runs (automation_id, name, at, ok, answer, ms) VALUES (?, ?, ?, ?, ?, ?)`,
    row.id, row.name, Math.floor(started / 1000), ok ? 1 : 0, answer.slice(0, 4000), Date.now() - started,
  );
  run(`UPDATE automations SET last_run_at = ? WHERE id = ?`, Math.floor(started / 1000), row.id);
  emitEvent("automations-changed", null);
  return ok;
}

// ---- The schedule ---------------------------------------------------------

/**
 * When an automation is next due, in epoch seconds, from its last run (or
 * its creation, so a new daily automation waits for its first slot instead
 * of running at once). Webhook automations never run on a schedule.
 */
export function nextDueAt(a, nowMs = Date.now()) {
  const base = (a.last_run_at ?? a.created_at ?? 0) * 1000;
  if (a.kind === "every") {
    const minutes = Number(a.interval_minutes);
    if (!Number.isFinite(minutes) || minutes < 1) return null;
    return Math.floor((base + minutes * 60_000) / 1000);
  }
  if (a.kind === "hourly" || a.kind === "daily") {
    // The first slot after the base time.
    const slot = new Date(base);
    slot.setSeconds(0, 0);
    if (a.kind === "hourly") {
      slot.setMinutes(Number(a.minute) || 0);
      if (slot.getTime() <= base) slot.setHours(slot.getHours() + 1);
    } else {
      slot.setHours(Number(a.hour) || 0, Number(a.minute) || 0, 0, 0);
      if (slot.getTime() <= base) slot.setDate(slot.getDate() + 1);
    }
    return Math.floor(slot.getTime() / 1000);
  }
  return null;
}

/** The automations due now: enabled, scheduled, and past their next slot. */
export function dueAutomations(list, nowMs = Date.now()) {
  return list.filter((a) => {
    if (!a.enabled || a.kind === "webhook") return false;
    const due = nextDueAt(a, nowMs);
    return due !== null && due * 1000 <= nowMs;
  });
}

let schedulerTimer = null;

/** One pass: runs every due automation, one at a time. */
export async function automationsTick(nowMs = Date.now()) {
  let list;
  try {
    list = state().automations;
  } catch (e) {
    log("warn", "automations: could not read the schedule", String(e?.message ?? e));
    return 0;
  }
  const due = dueAutomations(list, nowMs).filter((a) => !runningNow.has(a.id));
  if (due.length === 0) return 0;
  // No model loaded: wait for one instead of filling the history with failures.
  try {
    resolveTarget({});
  } catch {
    return 0;
  }
  let ran = 0;
  for (const a of due) {
    try {
      await automationsRunNow(a.id);
      ran += 1;
    } catch (e) {
      log("warn", "automation run failed", `${a.name}: ${e?.message ?? e}`);
    }
  }
  return ran;
}

/** Starts checking the schedule every 30 seconds while the app runs. */
export function startAutomationScheduler(intervalMs = 30_000) {
  if (schedulerTimer) return;
  let busy = false;
  schedulerTimer = setInterval(() => {
    if (busy) return;
    busy = true;
    automationsTick()
      .catch(() => 0)
      .finally(() => {
        busy = false;
      });
  }, intervalMs);
  schedulerTimer.unref?.();
}

export function stopAutomationScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  schedulerTimer = null;
}
