// Slice 6: memory / notes / usage / tasks / bots / automations / goals /
// skills / MCP / agents — the 16 blank rows in the GOAT dissection's
// "Memory, notes, usage, tasks, bots, automations, goals, skills, MCP,
// agents" table. Backends live here; the UI calls them through ipc.mjs.
// A bot is a standing conversation that answers and spawns task threads,
// built on the existing chat/threads/automations machinery — not a second
// chat engine. Webhook triggers and the MCP server ride on slice 5's
// headless/share server (share.mjs routes into the functions here).

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AppError } from "../core/errors.mjs";
import { all, get, run } from "../core/db.mjs";
import { loadConfig, updateConfig } from "../core/config.mjs";
import { memoryDir, appDir } from "../core/paths.mjs";
import { createNote, listNotes, updateNote as memoryUpdateNote } from "./memory.mjs";
import { saveThread, appendMessage } from "./threads.mjs";
import { quickAnswer } from "./chat.mjs";
import { getAutomation, recordAutomationRun } from "./automations.mjs";
import { DRIVERS } from "./slice5.mjs";

const nowSecs = () => Math.floor(Date.now() / 1000);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const bad = (msg) => { throw AppError.invalidInput(msg); };
const boolOf = (v, fallback) => (v === undefined ? fallback : v === true);
const cleanStr = (v, max) => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  if (!t) return null;
  return t.length > max ? t.slice(0, max) : t;
};
const newId = (prefix) => `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0")}`;

// ---- 1. Memory settings ----------------------------------------------------
// Stored in config `memory_settings`. chat.mjs reads the same shape
// directly (it cannot import this module — this module imports chat.mjs
// for quickAnswer — so the defaults below are mirrored there).

export const AGENT_ACCESS_LEVELS = ["none", "read", "read_write"];

export function normalizeMemorySettings(input, current = {}) {
  const next = isObj(input) ? input : {};
  const access = next.agent_access ?? current.agent_access ?? "read_write";
  if (!AGENT_ACCESS_LEVELS.includes(access)) bad("Agent memory access is none, read, or read+write.");
  const limit = next.per_turn_limit ?? current.per_turn_limit ?? 5;
  if (!Number.isInteger(limit) || limit < 0 || limit > 20) bad("The per-turn memory limit is 0–20 notes.");
  const model = next.model === undefined ? (current.model ?? null) : next.model;
  if (model !== null && (typeof model !== "string" || !model.trim() || model.length > 200)) {
    bad("The memory model must be a model id, or empty for the chat model.");
  }
  return {
    enabled: boolOf(next.enabled, current.enabled ?? true),
    remember_conversations: boolOf(next.remember_conversations, current.remember_conversations ?? true),
    model: model === null ? null : model.trim(),
    agent_access: access,
    per_turn_limit: limit,
  };
}

export const memorySettings = () => normalizeMemorySettings(loadConfig().memory_settings ?? {});
export const setMemorySettings = (patch) => {
  const next = normalizeMemorySettings(patch ?? {}, loadConfig().memory_settings ?? {});
  updateConfig((c) => { c.memory_settings = next; });
  return next;
};

// ---- 2. Memory import ------------------------------------------------------
// GOAT's MemoryImportReader discovers Codex / Claude / OMO / Aside
// profiles on the device. Local equivalents, all plain Markdown on disk:
//   Codex  ~/.codex/MEMORY.md (+ ~/.codex/*.md ad-hoc notes)
//   Claude ~/.claude/CLAUDE.md, ~/.claude/projects/*/CLAUDE.md + memory files
//   OMO    ~/.omo/memory/ (omo-memory-core profile)
//   Aside  ~/.aside/ pages (aside-semantic profile)
// Discovery reads file names + first lines only; import copies at most 32
// notes per batch into ~/.aiassistant/memory via createNote, skipping
// titles that already exist.

export const MEMORY_IMPORT_FORMATS = ["codex", "claude", "omo", "aside"];

const IMPORT_ROOTS = (home) => ({
  codex: [path.join(home, ".codex")],
  claude: [path.join(home, ".claude")],
  omo: [path.join(home, ".omo"), path.join(home, ".config", "omo")],
  aside: [path.join(home, ".aside")],
});

const IMPORT_GLOBS = {
  codex: [/^MEMORY\.md$/i, /\.md$/i],
  claude: [/^CLAUDE\.md$/i, /memory.*\.md$/i, /\.md$/i],
  omo: [/\.md$/i],
  aside: [/\.md$/i],
};

function scanImportDir(dir, patterns, depth = 0) {
  const found = [];
  if (depth > 3) return found;
  let names;
  try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
  for (const entry of names) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      found.push(...scanImportDir(full, patterns, depth + 1));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".md")) {
      if (patterns.some((re) => re.test(entry.name))) found.push(full);
    }
  }
  return found;
}

/** One discovered profile: where it lives, how many notes it holds, a preview. */
export function discoverMemoryImports(home = os.homedir()) {
  const out = [];
  for (const format of MEMORY_IMPORT_FORMATS) {
    for (const root of IMPORT_ROOTS(home)[format]) {
      const files = scanImportDir(root, IMPORT_GLOBS[format]);
      if (!files.length) continue;
      const preview = files.slice(0, 5).map((file) => {
        let first = "";
        try { first = fs.readFileSync(file, "utf8").split("\n").find((l) => l.trim()) ?? ""; } catch { /* unreadable */ }
        return { file, title: path.basename(file, ".md"), first: first.slice(0, 120) };
      });
      out.push({ format, root, label: `${format} — ${path.basename(root) || root}`, count: files.length, files, preview });
    }
  }
  return out;
}

/** Import at most 32 notes from one discovered profile, in one batch. */
export function importMemories({ format, root, indices, home } = {}) {
  if (!MEMORY_IMPORT_FORMATS.includes(format)) bad("Import format is codex, claude, omo, or aside.");
  const discovered = discoverMemoryImports(home ?? os.homedir()).find((d) => d.format === format && d.root === root);
  if (!discovered) throw AppError.notFound("That memory profile is no longer on this device.");
  const wanted = Array.isArray(indices) && indices.length ? indices : discovered.files.map((_, i) => i);
  if (wanted.length > 32) bad("Import at most 32 memories per batch.");
  const existing = new Set(listNotes().map((n) => n.title.toLowerCase()));
  const imported = [];
  const skipped = [];
  for (const i of wanted) {
    const file = discovered.files[i];
    if (!file) continue;
    let raw;
    try { raw = fs.readFileSync(file, "utf8"); } catch { skipped.push({ file, reason: "unreadable" }); continue; }
    const lines = raw.split("\n");
    const title = (lines[0] ?? "").startsWith("# ") ? lines[0].slice(2).trim() : path.basename(file, ".md");
    if (existing.has(title.toLowerCase())) { skipped.push({ file, reason: "already imported" }); continue; }
    const body = lines.slice(1).join("\n").trim();
    const note = createNote(title, body, [format, "imported"]);
    existing.add(title.toLowerCase());
    imported.push({ path: note.path, title: note.title });
  }
  return { imported, skipped, total: discovered.count };
}

// ---- 3. Memory sync / hub --------------------------------------------------
// Sync runs over slice 5's hub nodes: the node's share server serves
// GET/POST /api/memory-sync (share.mjs). The hub never stores the node's
// pairing token — it lives in the node's share URL, which is how the node
// was enrolled (a pairing link). Newer `modified` wins; the losing copy
// is kept for 30 days in the `memory_reverts` table and can be restored.

export const SYNC_REVERT_DAYS = 30;

export function syncRevertList() {
  const cutoff = nowSecs() - SYNC_REVERT_DAYS * 86400;
  run(`DELETE FROM memory_reverts WHERE at < ?`, cutoff);
  return all(`SELECT * FROM memory_reverts ORDER BY at DESC`).map((r) => ({
    id: r.id, note_path: r.note_path, title: r.title, at: r.at,
    content: r.content, tags: JSON.parse(r.tags || "[]"),
  }));
}

export function syncRevertRestore(id) {
  const row = get(`SELECT * FROM memory_reverts WHERE id = ?`, Number(id));
  if (!row) throw AppError.notFound("That reverted copy is gone.");
  const note = createNote(row.title, row.content, JSON.parse(row.tags || "[]"));
  run(`DELETE FROM memory_reverts WHERE id = ?`, Number(id));
  return note;
}

function stashRevert(note) {
  run(
    `INSERT INTO memory_reverts (note_path, title, content, tags, at) VALUES (?, ?, ?, ?, ?)`,
    note.path, note.title, note.content ?? "", JSON.stringify(note.tags ?? []), nowSecs(),
  );
}

/**
 * Merge incoming notes into this machine's memory. Returns what was
 * accepted and what conflicted. `incoming` is [{title, content, tags,
 * modified}]; a note is keyed by title (case-insensitive).
 */
export function applySyncNotes(incoming) {
  const accepted = [];
  const conflicts = [];
  const mine = new Map(listNotes().map((n) => [n.title.toLowerCase(), n]));
  for (const item of Array.isArray(incoming) ? incoming : []) {
    const title = cleanStr(item?.title, 200);
    if (!title) continue;
    const content = String(item?.content ?? "");
    const tags = Array.isArray(item?.tags) ? item.tags.map(String).slice(0, 20) : [];
    const modified = Number.isFinite(Number(item?.modified)) ? Math.round(Number(item.modified)) : nowSecs();
    const existing = mine.get(title.toLowerCase());
    if (!existing) {
      const note = createNote(title, content, tags);
      stampModified(note.path, modified);
      mine.set(title.toLowerCase(), { ...note, modified });
      accepted.push({ title, action: "created" });
    } else if (modified > (existing.modified ?? 0)) {
      stashRevert(existing);
      const note = updateNoteByPath(existing.path, content, tags);
      stampModified(existing.path, modified);
      mine.set(title.toLowerCase(), { ...note, modified });
      accepted.push({ title, action: "updated" });
      conflicts.push({ title, kept: "theirs", revert_days: SYNC_REVERT_DAYS });
    } else if (modified < (existing.modified ?? 0)) {
      conflicts.push({ title, kept: "ours", revert_days: SYNC_REVERT_DAYS });
    }
    // Equal timestamps: identical enough; nothing to do.
  }
  return { accepted, conflicts };
}

function stampModified(file, secs) {
  // A note pulled from another device keeps the source's timestamp, not
  // "now" — otherwise a later, genuinely newer remote copy could never
  // win a merge against the pull time. Both the file mtime and the DB row
  // carry it (syncNotesFromDisk skips rows already in the DB, so the file
  // alone would not be enough).
  try { fs.utimesSync(file, new Date(secs * 1000), new Date(secs * 1000)); } catch { /* best effort */ }
  try { run(`UPDATE notes SET modified = ? WHERE path = ?`, secs, file); } catch { /* best effort */ }
}

function updateNoteByPath(p, content, tags) {
  memoryUpdateNote(p, content, tags);
  return listNotes().find((n) => n.path === p);
}

function hubNodeById(id) {
  const node = (loadConfig().hub_nodes ?? []).find((n) => n.id === id);
  if (!node) throw AppError.notFound("That hub node is not enrolled.");
  return node;
}

function nodeToken(node) {
  // The pairing token travels in the share URL's query (?token=…); the hub
  // deliberately does not store it anywhere else. It goes stale when the
  // node's share session restarts — re-enroll the node with its fresh link.
  try {
    const u = new URL(node.base_url);
    return u.searchParams.get("token") ?? u.searchParams.get("pair") ?? "";
  } catch { return ""; }
}

async function syncFetch(node, method, body) {
  const token = nodeToken(node);
  const url = `${node.base_url.replace(/\/+$/, "")}/api/memory-sync${token ? `?pair=${encodeURIComponent(token)}` : ""}`;
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`The node answered ${res.status}.`);
  return res.json();
}

export function syncNotesForPush() {
  return listNotes().map((n) => ({ title: n.title, content: n.content, tags: n.tags, modified: n.modified }));
}

export async function memorySyncPush(nodeId) {
  const node = hubNodeById(nodeId);
  const result = await syncFetch(node, "POST", { notes: syncNotesForPush() });
  return { node: node.label, ...result };
}

export async function memorySyncPull(nodeId) {
  const node = hubNodeById(nodeId);
  const remote = await syncFetch(node, "GET");
  const result = applySyncNotes(remote.notes ?? []);
  return { node: node.label, ...result };
}

// ---- 5. Notes: start work, links, attachments, conflicts -----------------

const NOTE_STATUSES = ["idea", "doing", "done"];

export function noteStatusOf(note) {
  for (const s of NOTE_STATUSES) if ((note.tags ?? []).includes(s)) return s;
  return null;
}

export function noteSetStatus(pathStr, status) {
  if (!NOTE_STATUSES.includes(status)) bad("Note status is idea, doing, or done.");
  const note = listNotes().find((n) => n.path === pathStr);
  if (!note) throw AppError.notFound("That note is not in memory.");
  const tags = (note.tags ?? []).filter((t) => !NOTE_STATUSES.includes(t));
  tags.push(status);
  memoryUpdateNote(pathStr, note.content, tags);
  return listNotes().find((n) => n.path === pathStr);
}

/** Start work from a note: status → doing, a thread is created and linked. */
export function noteStartWork(pathStr, threadId = null) {
  const note = listNotes().find((n) => n.path === pathStr);
  if (!note) throw AppError.notFound("That note is not in memory.");
  const id = threadId && /^[A-Za-z0-9_-]{1,64}$/.test(threadId) ? threadId : newId("thread");
  saveThread({
    threadId: id,
    title: note.title,
    systemPrompt: null,
    messages: [{ role: "user", content: `Work from this note:\n\n# ${note.title}\n\n${note.content}`, ts: Date.now() }],
    folder: null,
  });
  noteSetStatus(pathStr, "doing");
  run(`INSERT OR REPLACE INTO note_threads (note_path, thread_id) VALUES (?, ?)`, pathStr, id);
  return { thread_id: id, note: listNotes().find((n) => n.path === pathStr) };
}

export function noteLinks(pathStr) {
  return all(`SELECT thread_id FROM note_threads WHERE note_path = ?`, pathStr).map((r) => r.thread_id);
}

export function noteLink(pathStr, threadId) {
  if (!listNotes().some((n) => n.path === pathStr)) throw AppError.notFound("That note is not in memory.");
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(String(threadId ?? ""))) bad("That thread id is not valid.");
  run(`INSERT OR REPLACE INTO note_threads (note_path, thread_id) VALUES (?, ?)`, pathStr, String(threadId));
  return noteLinks(pathStr);
}

export function noteUnlink(pathStr, threadId) {
  run(`DELETE FROM note_threads WHERE note_path = ? AND thread_id = ?`, pathStr, String(threadId));
  return noteLinks(pathStr);
}

export function noteThreadsFor(threadId) {
  return all(`SELECT note_path FROM note_threads WHERE thread_id = ?`, String(threadId)).map((r) => r.note_path);
}

// Attachments: files pasted/dropped onto a note, ≤50 MB each, kept under
// memory/.attachments/<note-stem>/ and served back as local files.
export const NOTE_ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;

export function noteAttachmentsDir(notePath) {
  const stem = path.basename(notePath, ".md");
  return path.join(memoryDir(), ".attachments", stem);
}

export function noteAttachmentsList(notePath) {
  const dir = noteAttachmentsDir(notePath);
  let names;
  try { names = fs.readdirSync(dir); } catch { return []; }
  return names
    .filter((n) => { try { return fs.statSync(path.join(dir, n)).isFile(); } catch { return false; } })
    .map((n) => {
      const st = fs.statSync(path.join(dir, n));
      return { name: n, path: path.join(dir, n), size: st.size, modified: Math.floor(st.mtimeMs / 1000) };
    })
    .sort((a, b) => b.modified - a.modified);
}

export function noteAttachmentAdd(notePath, name, base64) {
  if (!listNotes().some((n) => n.path === notePath)) throw AppError.notFound("That note is not in memory.");
  const clean = String(name ?? "").split(/[\\/]/).pop().trim();
  if (!clean || clean === "." || clean === "..") bad("Give the attachment a file name.");
  const bytes = Buffer.from(String(base64 ?? ""), "base64");
  if (bytes.length === 0) bad("That attachment is empty.");
  if (bytes.length > NOTE_ATTACHMENT_MAX_BYTES) bad("Attachments are at most 50 MB.");
  const dir = noteAttachmentsDir(notePath);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, clean);
  fs.writeFileSync(file, bytes);
  return { name: clean, path: file, size: bytes.length, modified: nowSecs() };
}

export function noteAttachmentRemove(notePath, name) {
  const clean = String(name ?? "").split(/[\\/]/).pop();
  const file = path.join(noteAttachmentsDir(notePath), clean);
  try { fs.unlinkSync(file); } catch { throw AppError.notFound("That attachment is not on the note."); }
  return noteAttachmentsList(notePath);
}

/** Update a note only when it has not changed since it was read. */
export function noteUpdateChecked({ path: pathStr, content, tags, expected_modified }) {
  const note = listNotes().find((n) => n.path === pathStr);
  if (!note) throw AppError.notFound("That note is not in memory.");
  const expected = Number(expected_modified);
  if (Number.isFinite(expected) && (note.modified ?? 0) !== expected) {
    throw new AppError("NOTE_CONFLICT", "This note changed since you opened it.", {
      detail: JSON.stringify({ theirs: note.content, theirs_modified: note.modified }),
    });
  }
  memoryUpdateNote(pathStr, content, tags);
  return listNotes().find((n) => n.path === pathStr);
}

// ---- 7. Custom model prices + map-to-model --------------------------------

export function normalizeUsagePrices(input, current = []) {
  const rows = Array.isArray(input) ? input : (Array.isArray(current) ? current : []);
  if (rows.length > 200) bad("Keep at most 200 custom model prices.");
  const seen = new Set();
  return rows.map((r) => {
    const model = cleanStr(r?.model, 200);
    if (!model) bad("Each price row needs a model id.");
    const key = model.toLowerCase();
    if (seen.has(key)) bad(`Two price rows name ${model}.`);
    seen.add(key);
    const num = (v) => {
      if (v === null || v === undefined) return null;
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0 || n > 1000) bad(`The price for ${model} must be 0–1000 USD per 1M tokens.`);
      return n;
    };
    const mapTo = r?.map_to === undefined || r?.map_to === null ? null : cleanStr(r.map_to, 200);
    if (mapTo !== null && mapTo.toLowerCase() === key) bad(`Map ${model} to a different model, not itself.`);
    return { model, input_usd_per_m: num(r?.input_usd_per_m) ?? 0, output_usd_per_m: num(r?.output_usd_per_m) ?? 0, cache_usd_per_m: num(r?.cache_usd_per_m), map_to: mapTo };
  });
}

export const usagePrices = () => normalizeUsagePrices(loadConfig().usage_prices ?? []);
export const setUsagePrices = (rows) => {
  const next = normalizeUsagePrices(rows ?? [], loadConfig().usage_prices ?? []);
  updateConfig((c) => { c.usage_prices = next; });
  return next;
};

/** Resolve a model id through map-to chains (cycle-safe), then its price. */
export function resolveMappedModel(model, prices) {
  let current = String(model ?? "");
  const seen = new Set();
  for (let i = 0; i < 10 && current && !seen.has(current.toLowerCase()); i += 1) {
    seen.add(current.toLowerCase());
    const row = (prices ?? []).find((p) => p.model.toLowerCase() === current.toLowerCase());
    if (!row?.map_to) break;
    current = row.map_to;
  }
  return current;
}

export function priceForModel(model, prices, openrouter = {}) {
  const mapped = resolveMappedModel(model, prices);
  const row = (prices ?? []).find((p) => p.model.toLowerCase() === mapped.toLowerCase());
  if (row) return { model: mapped, input: row.input_usd_per_m, output: row.output_usd_per_m, cache: row.cache_usd_per_m, source: "custom" };
  const or = openrouter[mapped] ?? openrouter[String(model ?? "")];
  if (or) return { model: mapped, input: Number(or.input ?? or.input_usd_per_m ?? 0), output: Number(or.output ?? or.output_usd_per_m ?? 0), cache: or.cache != null ? Number(or.cache) : null, source: "openrouter" };
  return { model: mapped, input: null, output: null, cache: null, source: "unknown" };
}

/** USD cost of one answer under the price table (null when unpriced). */
export function costFor({ model, input_tokens, output_tokens, cache_tokens }, prices, openrouter = {}) {
  const price = priceForModel(model, prices, openrouter);
  if (price.input === null || price.output === null) return null;
  const cacheRate = price.cache ?? price.input;
  return ((input_tokens ?? 0) * price.input + (output_tokens ?? 0) * price.output + (cache_tokens ?? 0) * cacheRate) / 1_000_000;
}

// ---- 8. Usage limits / spend caps ------------------------------------------
// Spend is computed from the usage log (~/.aiassistant/usage.jsonl, the
// same file usage.mjs aggregates) plus the ledger, priced with the table
// above. Per-source limits key on the log's `source` field (chat, bot,
// automation, fanout…); the pooled cap covers everything in the window.

export function normalizeUsageLimits(input, current = {}) {
  const next = isObj(input) ? input : {};
  const sources = Array.isArray(next.per_source) ? next.per_source : (Array.isArray(current.per_source) ? current.per_source : []);
  if (sources.length > 50) bad("Keep at most 50 per-source limits.");
  const cleanSources = sources.map((s) => {
    const source = cleanStr(s?.source, 80);
    if (!source) bad("Each per-source limit needs a source name.");
    const usd = Number(s?.usd);
    if (!Number.isFinite(usd) || usd <= 0 || usd > 100000) bad(`The limit for ${source} must be 0–100000 USD.`);
    return { source, usd };
  });
  const pooled = next.pooled_usd === undefined ? (current.pooled_usd ?? null) : next.pooled_usd;
  if (pooled !== null && (!Number.isFinite(Number(pooled)) || Number(pooled) <= 0 || Number(pooled) > 100000)) {
    bad("The pooled cap must be 0–100000 USD, or empty for no cap.");
  }
  const pct = next.notify_at_pct ?? current.notify_at_pct ?? 80;
  if (!Number.isInteger(pct) || pct < 1 || pct > 100) bad("Warn at 1–100% of a cap.");
  return { per_source: cleanSources, pooled_usd: pooled === null ? null : Number(pooled), notify_at_pct: pct };
}

export const usageLimits = () => normalizeUsageLimits(loadConfig().usage_limits ?? {});
export const setUsageLimits = (patch) => {
  const next = normalizeUsageLimits(patch ?? {}, loadConfig().usage_limits ?? {});
  updateConfig((c) => { c.usage_limits = next; });
  return next;
};

/** Spend in the last `days` days, priced, with cap state. `prices` is the
 *  OpenRouter price map the UI already fetches (openrouter_model_prices). */
export function usageSpend(days = 30, openrouter = {}) {
  const want = Math.min(36500, Math.max(1, Math.round(Number(days) || 30)));
  const cutoff = nowSecs() - want * 86400;
  const prices = usagePrices();
  const limits = usageLimits();
  let total = 0;
  let unpriced = 0;
  const perSource = new Map();
  const perModel = new Map();
  let text = "";
  try { text = fs.readFileSync(path.join(appDir(), "usage.jsonl"), "utf8"); } catch { text = ""; }
  for (const line of text.split("\n")) {
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec || typeof rec.ts !== "number" || rec.ts < cutoff) continue;
    const cost = costFor(
      { model: rec.model ?? "", input_tokens: rec.input_tokens ?? 0, output_tokens: rec.output_tokens ?? 0, cache_tokens: rec.cache_tokens ?? 0 },
      prices, openrouter,
    );
    const source = String(rec.source ?? "chat");
    const acc = perSource.get(source) ?? { source, usd: 0, answers: 0, unpriced: 0 };
    acc.answers += 1;
    if (cost === null) { acc.unpriced += 1; unpriced += 1; continue; }
    acc.usd += cost;
    total += cost;
    perSource.set(source, acc);
    const key = resolveMappedModel(rec.model ?? "", prices);
    const m = perModel.get(key) ?? { model: key, usd: 0, answers: 0 };
    m.usd += cost;
    m.answers += 1;
    perModel.set(key, m);
  }
  const perSourceOut = [...perSource.values()].map((s) => {
    const limit = limits.per_source.find((l) => l.source === s.source);
    return { ...s, limit_usd: limit?.usd ?? null, pct: limit ? Math.round((s.usd / limit.usd) * 100) : null,
      breached: limit ? s.usd >= limit.usd : false, near: limit ? s.usd >= (limit.usd * limits.notify_at_pct) / 100 : false };
  }).sort((a, b) => b.usd - a.usd);
  const pooled = limits.pooled_usd;
  return {
    days: want, total_usd: total, unpriced_answers: unpriced,
    per_source: perSourceOut,
    per_model: [...perModel.values()].sort((a, b) => b.usd - a.usd),
    pooled_usd: pooled,
    pooled_pct: pooled ? Math.round((total / pooled) * 100) : null,
    pooled_breached: pooled ? total >= pooled : false,
    pooled_near: pooled ? total >= (pooled * limits.notify_at_pct) / 100 : false,
    notify_at_pct: limits.notify_at_pct,
  };
}

// ---- 9. Webhook triggers ---------------------------------------------------
// An automation with kind "webhook" runs when a signed POST lands on the
// share server at /webhooks/<trigger id>. Secrets live in config
// `webhook_secrets` (same trust level as provider API keys) and are shown
// once; only their SHA-256 is kept beside the trigger. Filters are
// {path, op, value} over the JSON body; dedupe keys are body paths whose
// value must not repeat within 24 h.

export const WEBHOOK_FILTER_OPS = ["equals", "contains", "starts_with", "exists"];

export function normalizeWebhookTrigger(input, current = {}) {
  const next = isObj(input) ? input : {};
  const automationId = cleanStr(next.automation_id, 64) ?? cleanStr(current.automation_id, 64);
  if (!automationId) bad("A webhook trigger needs an automation.");
  const filters = Array.isArray(next.filters) ? next.filters : (Array.isArray(current.filters) ? current.filters : []);
  if (filters.length > 20) bad("Keep at most 20 webhook filters.");
  const cleanFilters = filters.map((f) => {
    const p = cleanStr(f?.path, 200);
    if (!p) bad("Each webhook filter needs a dot path like body.action.");
    if (!WEBHOOK_FILTER_OPS.includes(f?.op)) bad("Webhook filter ops are equals, contains, starts_with, or exists.");
    return { path: p, op: f.op, value: f?.value === undefined ? null : String(f.value).slice(0, 500) };
  });
  const dedupeKey = next.dedupe_key === undefined ? (current.dedupe_key ?? null) : next.dedupe_key;
  if (dedupeKey !== null && (typeof dedupeKey !== "string" || !dedupeKey.trim() || dedupeKey.length > 200)) {
    bad("The dedupe key is a dot path in the body, or empty.");
  }
  return {
    id: typeof current.id === "string" && current.id ? current.id : newId("hook"),
    automation_id: automationId,
    filters: cleanFilters,
    dedupe_key: dedupeKey === null ? null : dedupeKey.trim(),
    secret_hash: typeof current.secret_hash === "string" ? current.secret_hash : null,
    enabled: boolOf(next.enabled, current.enabled ?? true),
    created_at: typeof current.created_at === "number" ? current.created_at : nowSecs(),
  };
}

const webhookTriggers = () => all(`SELECT * FROM webhook_triggers ORDER BY created_at ASC`).map((r) => ({
  id: r.id, automation_id: r.automation_id, filters: JSON.parse(r.filters || "[]"),
  dedupe_key: r.dedupe_key, secret_hash: r.secret_hash, enabled: r.enabled === 1, created_at: r.created_at,
}));

export function webhookList() {
  return {
    triggers: webhookTriggers().map(({ secret_hash, ...t }) => t),
    deliveries: all(`SELECT * FROM webhook_deliveries ORDER BY at DESC LIMIT 50`).map((r) => ({
      id: r.id, trigger_id: r.trigger_id, at: r.at, status: r.status,
      dedupe_key: r.dedupe_key, summary: r.summary,
    })),
  };
}

/** Create a trigger and issue its secret (shown once — store it). */
export function webhookCreate(input) {
  const trigger = normalizeWebhookTrigger(input ?? {});
  const automation = getAutomation(trigger.automation_id);
  if (!automation) throw AppError.notFound("That automation does not exist.");
  const secret = crypto.randomBytes(24).toString("hex");
  trigger.secret_hash = crypto.createHash("sha256").update(secret).digest("hex");
  run(
    `INSERT INTO webhook_triggers (id, automation_id, filters, dedupe_key, secret_hash, enabled, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    trigger.id, trigger.automation_id, JSON.stringify(trigger.filters), trigger.dedupe_key,
    trigger.secret_hash, trigger.enabled ? 1 : 0, trigger.created_at,
  );
  const secrets = loadConfig().webhook_secrets ?? {};
  secrets[trigger.id] = secret;
  updateConfig((c) => { c.webhook_secrets = secrets; });
  return { trigger: { ...trigger, secret_hash: undefined }, secret, url_path: `/webhooks/${trigger.id}` };
}

export function webhookDelete(id) {
  run(`DELETE FROM webhook_triggers WHERE id = ?`, String(id));
  run(`DELETE FROM webhook_deliveries WHERE trigger_id = ?`, String(id));
  const secrets = loadConfig().webhook_secrets ?? {};
  delete secrets[String(id)];
  updateConfig((c) => { c.webhook_secrets = secrets; });
  return webhookList();
}

export function webhookSetEnabled(id, enabled) {
  const info = run(`UPDATE webhook_triggers SET enabled = ? WHERE id = ?`, enabled ? 1 : 0, String(id));
  if (info.changes === 0) throw AppError.notFound("That webhook trigger does not exist.");
  return webhookList();
}

function bodyAt(body, dotted) {
  const parts = String(dotted).replace(/^body\./, "").split(".").filter(Boolean);
  let cur = body;
  for (const part of parts) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = cur[part];
  }
  return cur;
}

export function webhookFiltersMatch(filters, body) {
  for (const f of filters ?? []) {
    const value = bodyAt(body, f.path);
    if (f.op === "exists") {
      if (value === undefined || value === null) return false;
    } else if (f.op === "equals") {
      if (String(value ?? "") !== String(f.value ?? "")) return false;
    } else if (f.op === "contains") {
      if (!String(value ?? "").includes(String(f.value ?? ""))) return false;
    } else if (f.op === "starts_with") {
      if (!String(value ?? "").startsWith(String(f.value ?? ""))) return false;
    }
  }
  return true;
}

function recordDelivery(triggerId, status, dedupeKey, summary) {
  const info = run(
    `INSERT INTO webhook_deliveries (trigger_id, at, status, dedupe_key, summary) VALUES (?, ?, ?, ?, ?)`,
    triggerId, nowSecs(), status, dedupeKey ?? null, String(summary ?? "").slice(0, 500),
  );
  return Number(info.lastInsertRowid);
}

function renderPromptTemplate(prompt, body) {
  let out = String(prompt ?? "");
  out = out.replace(/\{\{\s*body\s*\}\}/g, JSON.stringify(body));
  out = out.replace(/\{\{\s*body\.([a-zA-Z0-9_.]+)\s*\}\}/g, (_, p) => {
    const v = bodyAt(body, p);
    return v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
  });
  return out;
}

/**
 * Handle one inbound webhook POST. `rawBody` is the exact request bytes
 * (HMAC is computed over them); `signature` is the X-LocalAide-Signature
 * header (`sha256=<hex>`). Returns {status, detail}.
 */
export async function webhookReceive(triggerId, rawBody, signature) {
  const trigger = webhookTriggers().find((t) => t.id === triggerId);
  if (!trigger) return { status: "not_found", detail: "No trigger with that id." };
  if (!trigger.enabled) {
    recordDelivery(trigger.id, "ignored", null, "Trigger is off.");
    return { status: "ignored", detail: "That trigger is switched off." };
  }
  const secret = (loadConfig().webhook_secrets ?? {})[trigger.id];
  if (!secret) {
    recordDelivery(trigger.id, "rejected", null, "No secret issued for this trigger.");
    return { status: "rejected", detail: "This trigger has no secret. Re-create it." };
  }
  const expected = `sha256=${crypto.createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const sig = String(signature ?? "");
  const okSig = sig.length === expected.length &&
    crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!okSig) {
    recordDelivery(trigger.id, "rejected", null, "Bad signature.");
    return { status: "rejected", detail: "The signature does not match this trigger's secret." };
  }
  let body;
  try { body = JSON.parse(rawBody.toString("utf8")); } catch {
    recordDelivery(trigger.id, "rejected", null, "Body is not JSON.");
    return { status: "rejected", detail: "The body must be JSON." };
  }
  if (!webhookFiltersMatch(trigger.filters, body)) {
    recordDelivery(trigger.id, "ignored", null, "Filters did not match.");
    return { status: "ignored", detail: "The filters did not match this event." };
  }
  let dedupeValue = null;
  if (trigger.dedupe_key) {
    dedupeValue = bodyAt(body, trigger.dedupe_key);
    dedupeValue = dedupeValue === undefined ? null : String(dedupeValue);
    if (dedupeValue !== null) {
      const seen = get(
        `SELECT id FROM webhook_deliveries WHERE trigger_id = ? AND dedupe_key = ? AND at > ? AND status = 'delivered'`,
        trigger.id, dedupeValue, nowSecs() - 86400,
      );
      if (seen) {
        recordDelivery(trigger.id, "duplicate", dedupeValue, "Already delivered in the last 24 hours.");
        return { status: "duplicate", detail: "This event was already delivered." };
      }
    }
  }
  const automation = getAutomation(trigger.automation_id);
  if (!automation) {
    recordDelivery(trigger.id, "failed", dedupeValue, "Automation was deleted.");
    return { status: "failed", detail: "The automation behind this trigger was deleted." };
  }
  const started = Date.now();
  try {
    const answer = await quickAnswer(renderPromptTemplate(automation.prompt, body), { maxTokens: 1200 });
    recordAutomationRun(automation.id, true, answer.slice(0, 4000), Date.now() - started);
    recordDelivery(trigger.id, "delivered", dedupeValue, `Ran ${automation.name}.`);
    return { status: "delivered", detail: `Ran ${automation.name}.` };
  } catch (e) {
    recordAutomationRun(automation.id, false, e?.message ?? String(e), Date.now() - started);
    recordDelivery(trigger.id, "failed", dedupeValue, e?.message ?? String(e));
    return { status: "failed", detail: e?.message ?? String(e) };
  }
}

// ---- 10–12. Bots ------------------------------------------------------------
// A bot is a standing conversation: one row here, one thread per chat (the
// thread's JSON keeps its messages; the bots table keeps the roster).
// Bot memory is a per-bot memory.md plus a shared "all bots" file under
// ~/.aiassistant/bots/. Tasks are rows in bot_tasks; a task runs the bot's
// instructions over its body through quickAnswer and lands in its own
// thread, which is how a bot "spawns task threads".

export const BOT_TEMPLATES = [
  { id: "ci-watcher", name: "CI watcher", purpose: "Investigate failing checks.", instructions: "Identify the first actionable failure and suggest how to reproduce it. Cite the check name and URL.", first_message: "Which repository and checks should I watch?" },
  { id: "pr-reviewer", name: "PR reviewer", purpose: "Review incoming pull requests.", instructions: "Review the pull request for correctness and regression risk. Cite evidence for each finding.", first_message: "What should my review checklist cover for this repository?" },
  { id: "release-notes", name: "Release notes", purpose: "Draft weekly release notes.", instructions: "Summarize user-visible changes and flag anything that needs verification before it ships.", first_message: "Who are the release notes for, and where do changes come from?" },
  { id: "standup", name: "Standup", purpose: "Prepare a weekday check-in.", instructions: "Summarize progress, next steps, and blockers from the work shared. Keep it short.", first_message: "What shape should the standup take?" },
  { id: "issue-triager", name: "Issue triager", purpose: "Triage incoming issues.", instructions: "Identify missing information, suggest a priority, and propose a next step.", first_message: "What are the issue categories and priorities?" },
];

const BOT_COLORS = ["#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ec4899", "#14b8a6"];

export const botsDir = () => path.join(appDir(), "bots");
const botMemoryFile = (botId) => path.join(botsDir(), botId, "memory.md");
const sharedBotMemoryFile = () => path.join(botsDir(), "shared-memory.md");

function readBotMemoryFile(file) {
  try { return fs.readFileSync(file, "utf8"); } catch { return ""; }
}

export function botMemory(botId) {
  return {
    this_bot: readBotMemoryFile(botMemoryFile(botId)),
    all_bots: readBotMemoryFile(sharedBotMemoryFile()),
  };
}

/** Ask to change / ask to forget: append or clear a bot's memory. */
export function botMemoryWrite(botId, scope, content) {
  if (scope !== "this" && scope !== "all") bad("Bot memory scope is this bot or all bots.");
  const file = scope === "all" ? sharedBotMemoryFile() : botMemoryFile(botId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, String(content ?? ""), "utf8");
  return botMemory(botId);
}

export function botMemoryForget(botId, scope) {
  if (scope !== "this" && scope !== "all") bad("Bot memory scope is this bot or all bots.");
  const file = scope === "all" ? sharedBotMemoryFile() : botMemoryFile(botId);
  try { fs.unlinkSync(file); } catch { /* already gone */ }
  return botMemory(botId);
}

const rowToBot = (r) => ({
  id: r.id, name: r.name, instructions: r.instructions, model: r.model,
  color: r.color, tools: JSON.parse(r.tools || "[]"), hidden: r.hidden === 1,
  deleted: r.deleted === 1, template_id: r.template_id, first_message: r.first_message,
  created_at: r.created_at,
});

export function botsList() {
  return {
    bots: all(`SELECT * FROM bots ORDER BY created_at ASC`).map(rowToBot),
    templates: BOT_TEMPLATES,
  };
}

export function normalizeBot(input, current = {}) {
  const next = isObj(input) ? input : {};
  const name = cleanStr(next.name, 80) ?? cleanStr(current.name, 80);
  if (!name) bad("Give the bot a name.");
  const instructions = cleanStr(next.instructions, 8000) ?? cleanStr(current.instructions, 8000) ?? "";
  const model = next.model === undefined ? (current.model ?? null) : next.model;
  if (model !== null && (typeof model !== "string" || !model.trim() || model.length > 200)) {
    bad("The bot model must be a model id, or empty for the chat model.");
  }
  const color = BOT_COLORS.includes(next.color) ? next.color : (BOT_COLORS.includes(current.color) ? current.color : BOT_COLORS[0]);
  const tools = Array.isArray(next.tools) ? next.tools : (Array.isArray(current.tools) ? current.tools : []);
  return {
    id: typeof current.id === "string" && current.id ? current.id : newId("bot"),
    name, instructions, model: model === null ? null : model.trim(), color,
    tools: [...new Set(tools.map(String).map((t) => t.trim()).filter(Boolean))].slice(0, 50),
    hidden: boolOf(next.hidden, current.hidden ?? false),
    deleted: boolOf(next.deleted, current.deleted ?? false),
    template_id: next.template_id ?? current.template_id ?? null,
    first_message: cleanStr(next.first_message, 500) ?? current.first_message ?? "",
    created_at: typeof current.created_at === "number" ? current.created_at : nowSecs(),
  };
}

export function botSave(input) {
  const bot = normalizeBot(input ?? {});
  const existing = bot.id ? get(`SELECT * FROM bots WHERE id = ?`, bot.id) : null;
  const merged = existing ? normalizeBot(input ?? {}, rowToBot(existing)) : bot;
  run(
    `INSERT INTO bots (id, name, instructions, model, color, tools, hidden, deleted, template_id, first_message, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET name=excluded.name, instructions=excluded.instructions,
       model=excluded.model, color=excluded.color, tools=excluded.tools, hidden=excluded.hidden,
       deleted=excluded.deleted, template_id=excluded.template_id, first_message=excluded.first_message`,
    merged.id, merged.name, merged.instructions, merged.model, merged.color, JSON.stringify(merged.tools),
    merged.hidden ? 1 : 0, merged.deleted ? 1 : 0, merged.template_id, merged.first_message, merged.created_at,
  );
  return botsList();
}

export function botFromTemplate(templateId) {
  const template = BOT_TEMPLATES.find((t) => t.id === templateId);
  if (!template) throw AppError.notFound("That bot template does not exist.");
  const count = get(`SELECT COUNT(*) AS n FROM bots WHERE template_id = ?`, templateId)?.n ?? 0;
  return botSave({
    name: count === 0 ? template.name : `${template.name} ${count + 1}`,
    instructions: template.instructions,
    first_message: template.first_message,
    template_id: template.id,
  });
}

export function botHide(id, hidden) {
  const info = run(`UPDATE bots SET hidden = ? WHERE id = ? AND deleted = 0`, hidden ? 1 : 0, String(id));
  if (info.changes === 0) throw AppError.notFound("That bot is not on the roster.");
  return botsList();
}

export function botDelete(id) {
  const info = run(`UPDATE bots SET deleted = 1, hidden = 0 WHERE id = ?`, String(id));
  if (info.changes === 0) throw AppError.notFound("That bot is not on the roster.");
  return botsList();
}

export function botRestore(id) {
  const info = run(`UPDATE bots SET deleted = 0 WHERE id = ?`, String(id));
  if (info.changes === 0) throw AppError.notFound("That bot is not on the roster.");
  return botsList();
}

/** Share exports a bot package file (.localaide-bot.json); import reads one. */
export function botPackageExport(id) {
  const row = get(`SELECT * FROM bots WHERE id = ?`, String(id));
  if (!row) throw AppError.notFound("That bot is not on the roster.");
  const bot = rowToBot(row);
  const memory = botMemory(id);
  return {
    format: "localaide-bot",
    version: 1,
    bot: { name: bot.name, instructions: bot.instructions, model: bot.model, color: bot.color, tools: bot.tools, first_message: bot.first_message },
    memory: memory.this_bot,
  };
}

export function botPackageImport(pkg) {
  const data = isObj(pkg) ? pkg : null;
  if (!data || data.format !== "localaide-bot" || !isObj(data.bot)) {
    bad("That is not a LocalAide bot package (.localaide-bot.json).");
  }
  const saved = botSave({ ...data.bot });
  const bot = saved.bots.find((b) => b.name === data.bot.name);
  if (bot && typeof data.memory === "string" && data.memory.trim()) {
    botMemoryWrite(bot.id, "this", data.memory);
  }
  return botsList();
}

/** Open (or resume) the bot's standing conversation thread. */
export function botOpenThread(botId) {
  const row = get(`SELECT * FROM bots WHERE id = ? AND deleted = 0`, String(botId));
  if (!row) throw AppError.notFound("That bot is not on the roster.");
  const bot = rowToBot(row);
  const existing = get(`SELECT id FROM threads WHERE bot_id = ? ORDER BY updated_at DESC LIMIT 1`, botId);
  if (existing) return { thread_id: existing.id, bot };
  const id = newId("thread");
  saveThread({
    threadId: id,
    title: bot.name,
    systemPrompt: null,
    messages: bot.first_message
      ? [{ role: "assistant", content: bot.first_message, ts: Date.now() }]
      : [],
    folder: null,
  });
  run(`UPDATE threads SET bot_id = ? WHERE id = ?`, botId, id);
  return { thread_id: id, bot };
}

/** Answer in the bot's thread: instructions + bot memory, through the chat model.
 *  Both messages are appended to the thread, so the standing conversation
 *  keeps its history and the thread list shows the bot's chats. */
export async function botReply(botId, threadId, message) {
  const row = get(`SELECT * FROM bots WHERE id = ? AND deleted = 0`, String(botId));
  if (!row) throw AppError.notFound("That bot is not on the roster.");
  const bot = rowToBot(row);
  const memory = botMemory(botId);
  const system = [
    `You are ${bot.name}, a standing assistant bot. ${bot.instructions}`,
    memory.this_bot.trim() ? `Things to remember for this bot:\n${memory.this_bot.trim()}` : "",
    memory.all_bots.trim() ? `Things to remember for all bots:\n${memory.all_bots.trim()}` : "",
    "Answer in character. If you need the user, say so plainly instead of guessing.",
  ].filter(Boolean).join("\n\n");
  const target = resolveBotTarget(bot.model);
  const answer = await quickAnswer(String(message ?? ""), { maxTokens: 2000, system, ...target });
  appendMessage(threadId, { role: "user", content: String(message ?? ""), ts: Date.now() });
  appendMessage(threadId, { role: "assistant", content: answer, ts: Date.now() });
  return { answer, bot: { id: bot.id, name: bot.name } };
}

/** A bot model id → quickAnswer target: a saved cloud provider's model
 *  answers on that provider, anything else on the local engine. */
export function resolveBotTarget(model) {
  if (!model) return {};
  const cfg = loadConfig();
  for (const p of cfg.cloud_providers ?? []) {
    const ids = [p.model, ...(p.models ?? []).map((m) => m.id)];
    if (ids.some((id) => id === model)) {
      return { target: { provider_id: p.id, model } };
    }
  }
  return {};
}

// ---- Bot tasks ---------------------------------------------------------------

const rowToTask = (r) => ({
  id: r.id, bot_id: r.bot_id, title: r.title, body: r.body, thread_id: r.thread_id,
  status: r.status, pinned: r.pinned === 1, snoozed_until: r.snoozed_until,
  attempts: r.attempts, created_at: r.created_at, updated_at: r.updated_at,
  last_answer: r.last_answer,
});

export const BOT_TASK_STATUSES = ["open", "done", "read", "snoozed", "needs_you"];

export function botTasksList(botId = null) {
  const rows = botId
    ? all(`SELECT * FROM bot_tasks WHERE bot_id = ? ORDER BY pinned DESC, updated_at DESC`, String(botId))
    : all(`SELECT * FROM bot_tasks ORDER BY pinned DESC, updated_at DESC`);
  return rows.map(rowToTask);
}

export function botTaskCreate({ bot_id, title, body, thread_id = null } = {}) {
  const bot = get(`SELECT id FROM bots WHERE id = ? AND deleted = 0`, String(bot_id ?? ""));
  if (!bot) throw AppError.notFound("That bot is not on the roster.");
  const cleanTitle = cleanStr(title, 200);
  if (!cleanTitle) bad("Give the task a title.");
  const id = newId("btask");
  const now = nowSecs();
  run(
    `INSERT INTO bot_tasks (id, bot_id, title, body, thread_id, status, pinned, snoozed_until, attempts, created_at, updated_at, last_answer)
     VALUES (?, ?, ?, ?, ?, 'open', 0, NULL, 0, ?, ?, NULL)`,
    id, String(bot_id), cleanTitle, String(body ?? ""), thread_id, now, now,
  );
  return botTasksList(String(bot_id));
}

export function botTaskSet({ id, status, pinned, snoozed_until } = {}) {
  const row = get(`SELECT * FROM bot_tasks WHERE id = ?`, String(id ?? ""));
  if (!row) throw AppError.notFound("That bot task does not exist.");
  const next = { ...rowToTask(row) };
  if (status !== undefined) {
    if (!BOT_TASK_STATUSES.includes(status)) bad("Bot task status is open, done, read, snoozed, or needs_you.");
    next.status = status;
  }
  if (pinned !== undefined) next.pinned = pinned === true;
  if (snoozed_until !== undefined) {
    next.snoozed_until = snoozed_until === null ? null : Math.round(Number(snoozed_until));
    if (next.snoozed_until !== null && (!Number.isFinite(next.snoozed_until) || next.snoozed_until < 0)) bad("Snooze until must be a Unix time.");
    if (next.status === "open" && next.snoozed_until !== null) next.status = "snoozed";
  }
  run(
    `UPDATE bot_tasks SET status = ?, pinned = ?, snoozed_until = ?, updated_at = ? WHERE id = ?`,
    next.status, next.pinned ? 1 : 0, next.snoozed_until, nowSecs(), String(id),
  );
  return botTasksList(next.bot_id);
}

export function botTaskSnooze(id, until) {
  return botTaskSet({ id, status: "snoozed", snoozed_until: until });
}

/** Retry a task as the next attempt: the bot works it again in its thread. */
export async function botTaskRetry(id) {
  const row = get(`SELECT * FROM bot_tasks WHERE id = ?`, String(id));
  if (!row) throw AppError.notFound("That bot task does not exist.");
  const task = rowToTask(row);
  const bot = get(`SELECT * FROM bots WHERE id = ? AND deleted = 0`, task.bot_id);
  if (!bot) throw AppError.notFound("That bot is not on the roster.");
  const threadId = task.thread_id ?? newId("thread");
  if (!task.thread_id) {
    saveThread({ threadId, title: task.title, systemPrompt: null, messages: [], folder: null });
    run(`UPDATE bot_tasks SET thread_id = ? WHERE id = ?`, threadId, id);
  }
  const started = Date.now();
  try {
    const { answer } = await botReply(task.bot_id, threadId, `Work this task:\n\n${task.title}\n\n${task.body}`);
    const needsYou = /\?\s*$/.test(answer.trim()) || /i need (you|more|clarification)/i.test(answer);
    run(
      `UPDATE bot_tasks SET status = ?, attempts = attempts + 1, updated_at = ?, last_answer = ? WHERE id = ?`,
      needsYou ? "needs_you" : "done", nowSecs(), answer.slice(0, 4000), id,
    );
    return { task: rowToTask(get(`SELECT * FROM bot_tasks WHERE id = ?`, id)), answer, ms: Date.now() - started };
  } catch (e) {
    run(
      `UPDATE bot_tasks SET status = 'needs_you', attempts = attempts + 1, updated_at = ?, last_answer = ? WHERE id = ?`,
      nowSecs(), `The bot could not run this task: ${e?.message ?? String(e)}`.slice(0, 4000), id,
    );
    return { task: rowToTask(get(`SELECT * FROM bot_tasks WHERE id = ?`, id)), answer: "", ms: Date.now() - started };
  }
}

// ---- 13. Per-thread automations ---------------------------------------------
// Automations carry a thread_id (added to the automations table in slice 6).
// A bound automation runs in its thread's context; the panel in chat lists
// the current thread's automations with toggle / run-now / edit.

export function threadAutomations(threadId) {
  return all(`SELECT * FROM automations WHERE thread_id = ? ORDER BY created_at ASC`, String(threadId)).map((r) => ({
    id: r.id, name: r.name, prompt: r.prompt, kind: r.kind, hour: r.hour ?? null,
    minute: r.minute ?? null, interval_minutes: r.interval_minutes ?? null,
    enabled: r.enabled === 1, created_at: r.created_at, last_run_at: r.last_run_at ?? null,
    thread_id: r.thread_id ?? null,
  }));
}

// ---- 14. Skill sources / scopes + provider built-in skills ------------------
// GOAT's providerSkills.ts: sources builtin / goat / app / repo / project /
// personal / system. LocalAide's own skills live in ~/.aiassistant/skills
// (personal) and in the workspace (project, when a skills folder is found
// next to the open folder). Built-in skills are GOAT's BUILTIN_SKILLS
// (packages/contracts/src/builtinSkills.ts); the drivers that carry them
// are BUILTIN_SKILL_PROVIDER_DRIVERS, mapped here onto LocalAide's
// slice-5 driver ids. Toggles live in config `provider_skills`
// { "<driver>:<skill>": false } — absent means enabled.

export const BUILTIN_SKILLS = [
  { name: "computer-use", display_name: "Computer Use", description: "Operate app windows on the computer that runs LocalAide. Loads on every turn that has computer use.", any_of: ["computer-use"] },
  { name: "browser", display_name: "Browser", description: "Read and operate web pages in LocalAide's browser. Loads on every turn that has the browser.", any_of: ["browser"] },
  { name: "screen-code", display_name: "Screen Code", description: "Run bounded JavaScript against available browser tabs or desktop apps. Loads when either surface is attached.", any_of: ["browser", "computer-use"] },
  { name: "goat-discipline", display_name: "Development discipline", description: "Guidance for code changes: size the work, prove each claim, stay safe, brief subagents. Loads when the message names it.", any_of: null },
  { name: "goat-docs", display_name: "LocalAide Docs", description: "Answer questions about LocalAide itself from its guides. Loads when the message names it.", any_of: null },
];

// Slice-5 driver id → GOAT driver name, for the carriers of built-in skills.
const BUILTIN_SKILL_DRIVERS = {
  "claude-code": "claudeAgent", codex: "codex", cursor: "cursor", fx: "fx",
  grok: "grok", antigravity: "antigravity", "acp-registry": "acpRegistry",
  pi: "pi",
};

export function skillSourcesScopes() {
  const toggles = loadConfig().provider_skills ?? {};
  const rows = [];
  // LocalAide's own skills: personal scope (the skills folder).
  rows.push({ name: "Local skills", source: "personal", scope: "personal", kind: "folder", detail: "~/.aiassistant/skills", enabled: true });
  // Workspace skills: a skills/ folder next to the open workspace folder.
  const wsSkills = path.join(appDir(), "workspace", "skills");
  if (fs.existsSync(wsSkills)) {
    rows.push({ name: "Workspace skills", source: "project", scope: "project", kind: "folder", detail: "workspace/skills", enabled: true });
  }
  // Built-in skills, per provider driver that carries them.
  for (const driver of DRIVERS) {
    if (!BUILTIN_SKILL_DRIVERS[driver.id]) continue;
    for (const skill of BUILTIN_SKILLS) {
      const key = `${driver.id}:${skill.name}`;
      rows.push({
        name: skill.display_name, source: "builtin", scope: "builtin", kind: "skill",
        detail: `${driver.label} · ${skill.name}`, enabled: toggles[key] !== false,
        driver: driver.id, skill: skill.name, description: skill.description,
      });
    }
  }
  // The local engine carries the two message-named built-ins as well.
  for (const skill of BUILTIN_SKILLS.filter((s) => s.any_of === null)) {
    const key = `local:${skill.name}`;
    rows.push({
      name: skill.display_name, source: "builtin", scope: "builtin", kind: "skill",
      detail: `This computer · ${skill.name}`, enabled: toggles[key] !== false,
      driver: "local", skill: skill.name, description: skill.description,
    });
  }
  return rows;
}

export function setProviderSkillEnabled(driver, skill, enabled) {
  const key = `${driver}:${skill}`;
  const toggles = loadConfig().provider_skills ?? {};
  if (enabled) delete toggles[key];
  else toggles[key] = false;
  updateConfig((c) => { c.provider_skills = toggles; });
  return skillSourcesScopes();
}

/** The built-in skill guidance a message names, for turns that carry skills. */
export function builtinSkillContext(message) {
  const text = String(message ?? "");
  const toggles = loadConfig().provider_skills ?? {};
  const out = [];
  for (const skill of BUILTIN_SKILLS) {
    if (!new RegExp(`\\b${skill.name}\\b`, "i").test(text)) continue;
    const enabled = Object.keys(BUILTIN_SKILL_DRIVERS).some((d) => toggles[`${d}:${skill.name}`] !== false) ||
      toggles[`local:${skill.name}`] !== false;
    if (enabled) out.push(`Built-in skill ${skill.name}: ${skill.description}`);
  }
  return out.join("\n");
}

// ---- 15. LocalAide as an MCP server -----------------------------------------
// Served by share.mjs at POST /mcp (one server per environment, like
// GOAT's McpHttpServer at <addr>/mcp). Auth is a share-client token with
// the "mcp" scope, or a pairing token for the read-only tools. Tools:
// localaide_describe, localaide_list_threads, localaide_search_memory,
// localaide_create_note, localaide_ask.

export const MCP_TOOLS = [
  { name: "localaide_describe", description: "Describe this LocalAide: what it can do and which tools exist.", inputSchema: { type: "object", properties: {} } },
  { name: "localaide_list_threads", description: "List saved conversations (id and title).", inputSchema: { type: "object", properties: {} } },
  { name: "localaide_search_memory", description: "Search memory notes.", inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] } },
  { name: "localaide_create_note", description: "Save a memory note (title, content, optional tags). Needs a client token.", inputSchema: { type: "object", properties: { title: { type: "string" }, content: { type: "string" }, tags: { type: "array", items: { type: "string" } } }, required: ["title", "content"] } },
  { name: "localaide_ask", description: "Ask LocalAide one question and get the answer. Needs a client token.", inputSchema: { type: "object", properties: { question: { type: "string" } }, required: ["question"] } },
];

const mcpText = (text) => ({ content: [{ type: "text", text }] });

/** One JSON-RPC 2.0 request. `canWrite` is true only for mcp-scoped clients. */
export async function mcpHandleRpc(request, canWrite) {
  const id = request?.id ?? null;
  const method = String(request?.method ?? "");
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  if (request?.jsonrpc !== "2.0" || !method) return fail(-32600, "Invalid Request.");
  if (method === "initialize") {
    return { jsonrpc: "2.0", id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "localaide", version: "0.2.5" } } };
  }
  if (method === "notifications/initialized" || method.startsWith("notifications/")) return null;
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
  if (method === "tools/call") {
    const name = String(request?.params?.name ?? "");
    const args = isObj(request?.params?.arguments) ? request.params.arguments : {};
    if (!MCP_TOOLS.some((t) => t.name === name)) return fail(-32602, `No tool named ${name}.`);
    if ((name === "localaide_create_note" || name === "localaide_ask") && !canWrite) {
      return fail(-32001, "That tool needs a client token with the mcp scope.");
    }
    try {
      if (name === "localaide_describe") {
        return { jsonrpc: "2.0", id, result: mcpText(`LocalAide 0.2.5 — a local-first desktop assistant. Tools: ${MCP_TOOLS.map((t) => t.name).join(", ")}. Memory notes, conversations, and one-question answers are available over this server.`) };
      }
      if (name === "localaide_list_threads") {
        const { listThreads } = await import("./threads.mjs");
        const threads = listThreads().map((t) => ({ id: t.id, title: t.title }));
        return { jsonrpc: "2.0", id, result: mcpText(JSON.stringify(threads)) };
      }
      if (name === "localaide_search_memory") {
        const { searchNotes } = await import("./memory.mjs");
        const hits = searchNotes(String(args.query ?? ""));
        return { jsonrpc: "2.0", id, result: mcpText(JSON.stringify(hits.map((h) => ({ path: h.path, title: h.title, snippet: h.snippet })))) };
      }
      if (name === "localaide_create_note") {
        const note = createNote(String(args.title ?? "Untitled"), String(args.content ?? ""), Array.isArray(args.tags) ? args.tags.map(String) : null);
        return { jsonrpc: "2.0", id, result: mcpText(`Saved note ${note.title} at ${note.path}.`) };
      }
      if (name === "localaide_ask") {
        const answer = await quickAnswer(String(args.question ?? ""), { maxTokens: 1200 });
        return { jsonrpc: "2.0", id, result: mcpText(answer) };
      }
    } catch (e) {
      return fail(-32603, e?.message ?? String(e));
    }
  }
  return fail(-32601, `No method ${method}.`);
}

// ---- 16. Running subagents / fleet view -------------------------------------
// The registry lives in subagents.mjs (no imports, so chat.mjs can use it
// without a cycle). Slice 6 reads it and promotes a child to a top-level
// thread: the child's task + report become a real saved conversation.

export { listSubagents, subagentPromote } from "./subagents.mjs";
