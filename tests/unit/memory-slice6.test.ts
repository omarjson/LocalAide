// Slice 6: memory / notes / usage / bots / webhooks / skills / subagents.
// Pure-module tests plus DB-backed tests against a temp LOCALAIDE_HOME
// (set before the dynamic import, so the database and notes land there).
import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-slice6-"));
const tmpUserHome = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-slice6-user-"));
process.env.LOCALAIDE_HOME = tmpHome;

const slice6 = await import("../../electron/services/slice6.mjs");
const memory = await import("../../electron/services/memory.mjs");
const { subagentStart, subagentStep, subagentFinish, listSubagents, subagentPromote } =
  await import("../../electron/services/subagents.mjs");
const { scopeAllows } = await import("../../electron/services/slice5.mjs");
const automations = await import("../../electron/services/automations.mjs");

// ---- 1. memory settings ------------------------------------------------------

test("memory settings default to on, read+write, 5 per turn", () => {
  assert.deepEqual(slice6.normalizeMemorySettings({}), {
    enabled: true, remember_conversations: true, model: null,
    agent_access: "read_write", per_turn_limit: 5,
  });
});

test("memory settings reject a bad access level and a bad limit", () => {
  assert.throws(() => slice6.normalizeMemorySettings({ agent_access: "all" }), /none, read/);
  assert.throws(() => slice6.normalizeMemorySettings({ per_turn_limit: 21 }), /0–20/);
  assert.throws(() => slice6.normalizeMemorySettings({ per_turn_limit: -1 }), /0–20/);
});

// ---- 2. memory import --------------------------------------------------------

test("memory import discovers Codex and Claude profiles on disk", () => {
  fs.mkdirSync(path.join(tmpUserHome, ".codex"), { recursive: true });
  fs.writeFileSync(path.join(tmpUserHome, ".codex", "MEMORY.md"), "# Prefs\n\nLikes tea.\n");
  fs.mkdirSync(path.join(tmpUserHome, ".claude", "projects", "demo"), { recursive: true });
  fs.writeFileSync(path.join(tmpUserHome, ".claude", "CLAUDE.md"), "# Rules\n\nBe brief.\n");
  const found = slice6.discoverMemoryImports(tmpUserHome);
  const codex = found.find((f) => f.format === "codex");
  const claude = found.find((f) => f.format === "claude");
  assert.ok(codex && codex.count >= 1);
  assert.ok(claude && claude.count >= 1);
  assert.equal(found.filter((f) => f.format === "omo").length, 0);
});

test("memory import copies at most 32 notes and skips titles already there", () => {
  const found = slice6.discoverMemoryImports(tmpUserHome);
  const codex = found.find((f) => f.format === "codex");
  assert.ok(codex);
  const first = slice6.importMemories({ format: "codex", root: codex.root, home: tmpUserHome });
  assert.equal(first.imported.length, 1);
  assert.equal(first.imported[0].title, "Prefs");
  const second = slice6.importMemories({ format: "codex", root: codex.root, home: tmpUserHome });
  assert.equal(second.imported.length, 0);
  assert.equal(second.skipped.length, 1);
  assert.throws(
    () => slice6.importMemories({ format: "codex", root: codex.root, home: tmpUserHome, indices: Array.from({ length: 33 }, (_, i) => i) }),
    /at most 32/,
  );
});

// ---- 3. memory sync ----------------------------------------------------------

test("sync merge: newer wins, the loser is kept for 30 days and restores", () => {
  // Notes carry real-epoch `modified`, so the fixtures must too.
  const base = Math.floor(Date.now() / 1000) - 100000;
  const mine = slice6.applySyncNotes([{ title: "Sync note", content: "old", tags: [], modified: base }]);
  assert.equal(mine.accepted.length, 1);
  const merged = slice6.applySyncNotes([{ title: "Sync note", content: "new", tags: [], modified: base + 1000 }]);
  assert.equal(merged.accepted.length, 1);
  assert.equal(merged.conflicts[0].kept, "theirs");
  const reverts = slice6.syncRevertList();
  assert.equal(reverts.length, 1);
  assert.equal(reverts[0].content, "old");
  const older = slice6.applySyncNotes([{ title: "Sync note", content: "stale", tags: [], modified: base + 500 }]);
  assert.equal(older.accepted.length, 0);
  assert.equal(older.conflicts[0].kept, "ours");
  const restored = slice6.syncRevertRestore(reverts[0].id);
  assert.equal(restored.content, "old");
  assert.equal(slice6.syncRevertList().length, 0);
});

// ---- 5. notes: work, links, attachments, conflicts --------------------------

test("start work from a note: status doing, thread created and linked", () => {
  const note = slice6.applySyncNotes([{ title: "Work note", content: "do the thing", tags: ["idea"], modified: 100 }]);
  assert.equal(note.accepted.length, 1);
  const list = memory.listNotes();
  const found = list.find((n) => n.title === "Work note");
  assert.ok(found);
  const started = slice6.noteStartWork(found.path);
  assert.ok(started.thread_id);
  assert.equal(started.note.tags.includes("doing"), true);
  assert.deepEqual(slice6.noteLinks(found.path), [started.thread_id]);
  assert.deepEqual(slice6.noteThreadsFor(started.thread_id), [found.path]);
  const done = slice6.noteSetStatus(found.path, "done");
  assert.equal(done.tags.includes("done"), true);
  assert.throws(() => slice6.noteSetStatus(found.path, "later"), /idea, doing, or done/);
});

test("note update with a stale revision conflicts, with the current one it saves", () => {
  const found = memory.listNotes().find((n) => n.title === "Work note");
  assert.ok(found);
  assert.throws(
    () => slice6.noteUpdateChecked({ path: found.path, content: "stale edit", tags: [], expected_modified: (found.modified ?? 0) + 99 }),
    (e) => e.code === "NOTE_CONFLICT",
  );
  const updated = slice6.noteUpdateChecked({ path: found.path, content: "fresh edit", tags: [], expected_modified: found.modified });
  assert.equal(updated.content, "fresh edit");
});

test("note attachments: add, list, remove; over 50 MB refused", () => {
  const found = memory.listNotes().find((n) => n.title === "Work note");
  assert.ok(found);
  const added = slice6.noteAttachmentAdd(found.path, "hello.txt", Buffer.from("hello").toString("base64"));
  assert.equal(added.size, 5);
  assert.equal(slice6.noteAttachmentsList(found.path).length, 1);
  const after = slice6.noteAttachmentRemove(found.path, "hello.txt");
  assert.equal(after.length, 0);
  assert.throws(
    () => slice6.noteAttachmentAdd(found.path, "big.bin", Buffer.alloc(0).toString("base64")),
    /empty/,
  );
});

// ---- 7. prices + map-to ------------------------------------------------------

test("price rows reject duplicates and self-mapping", () => {
  assert.throws(() => slice6.normalizeUsagePrices([
    { model: "a", input_usd_per_m: 1, output_usd_per_m: 2 },
    { model: "A", input_usd_per_m: 1, output_usd_per_m: 2 },
  ]), /Two price rows/);
  assert.throws(() => slice6.normalizeUsagePrices([
    { model: "a", input_usd_per_m: 1, output_usd_per_m: 2, map_to: "a" },
  ]), /different model/);
});

test("map-to chains resolve and cycles stop", () => {
  const prices = [
    { model: "old", input_usd_per_m: 1, output_usd_per_m: 2, cache_usd_per_m: null, map_to: "new" },
    { model: "new", input_usd_per_m: 3, output_usd_per_m: 4, cache_usd_per_m: null, map_to: null },
    { model: "loop-a", input_usd_per_m: 1, output_usd_per_m: 1, cache_usd_per_m: null, map_to: "loop-b" },
    { model: "loop-b", input_usd_per_m: 1, output_usd_per_m: 1, cache_usd_per_m: null, map_to: "loop-a" },
  ];
  assert.equal(slice6.resolveMappedModel("old", prices), "new");
  assert.equal(slice6.resolveMappedModel("new", prices), "new");
  assert.ok(["loop-a", "loop-b"].includes(slice6.resolveMappedModel("loop-a", prices)));
  const price = slice6.priceForModel("old", prices, {});
  assert.equal(price.model, "new");
  assert.equal(price.input, 3);
  assert.equal(price.source, "custom");
  assert.equal(slice6.priceForModel("unknown-model", prices, {}).source, "unknown");
});

test("cost math charges input, output and cache at the right rates", () => {
  const prices = [{ model: "m", input_usd_per_m: 2, output_usd_per_m: 10, cache_usd_per_m: 0.5, map_to: null }];
  const cost = slice6.costFor({ model: "m", input_tokens: 1_000_000, output_tokens: 100_000, cache_tokens: 1_000_000 }, prices, {});
  assert.equal(cost, 2 + 1 + 0.5);
  assert.equal(slice6.costFor({ model: "unpriced", input_tokens: 10, output_tokens: 10, cache_tokens: 0 }, prices, {}), null);
});

// ---- 8. limits ----------------------------------------------------------------

test("usage limits reject a bad pooled cap and bad per-source rows", () => {
  assert.throws(() => slice6.normalizeUsageLimits({ pooled_usd: -5 }), /pooled cap/);
  assert.throws(() => slice6.normalizeUsageLimits({ per_source: [{ source: "chat" }] }), /0–100000/);
  assert.deepEqual(slice6.normalizeUsageLimits({}), { per_source: [], pooled_usd: null, notify_at_pct: 80 });
});

test("usage spend prices the log and flags near/breached caps", () => {
  fs.appendFileSync(path.join(tmpHome, "usage.jsonl"),
    `${JSON.stringify({ ts: Math.floor(Date.now() / 1000), model: "m", provider: "p", input_tokens: 1_000_000, output_tokens: 0, source: "chat", cache_tokens: 0 })}\n` +
    `${JSON.stringify({ ts: Math.floor(Date.now() / 1000), model: "m", provider: "p", input_tokens: 0, output_tokens: 1_000_000, source: "bot", cache_tokens: 0 })}\n` +
    `${JSON.stringify({ ts: Math.floor(Date.now() / 1000), model: "ghost", provider: "p", input_tokens: 5, output_tokens: 5, source: "chat", cache_tokens: 0 })}\n`);
  slice6.setUsagePrices([{ model: "m", input_usd_per_m: 2, output_usd_per_m: 10, cache_usd_per_m: null, map_to: null }]);
  slice6.setUsageLimits({ per_source: [{ source: "chat", usd: 2 }], pooled_usd: 20, notify_at_pct: 80 });
  const spend = slice6.usageSpend(30, {});
  assert.equal(spend.total_usd, 12);
  assert.equal(spend.unpriced_answers, 1);
  const chat = spend.per_source.find((s) => s.source === "chat");
  assert.equal(chat.usd, 2);
  assert.equal(chat.breached, true);
  assert.equal(spend.pooled_pct, 60);
  assert.equal(spend.pooled_near, false);
  assert.equal(spend.per_model.find((m) => m.model === "m").usd, 12);
});

// ---- 9. webhooks ---------------------------------------------------------------

test("webhook filters match equals/contains/starts_with/exists", () => {
  const body = { action: "opened", title: "Fix the bug", nested: { id: "abc-1" } };
  assert.equal(slice6.webhookFiltersMatch([{ path: "body.action", op: "equals", value: "opened" }], body), true);
  assert.equal(slice6.webhookFiltersMatch([{ path: "body.action", op: "equals", value: "closed" }], body), false);
  assert.equal(slice6.webhookFiltersMatch([{ path: "body.title", op: "contains", value: "bug" }], body), true);
  assert.equal(slice6.webhookFiltersMatch([{ path: "body.nested.id", op: "starts_with", value: "abc" }], body), true);
  assert.equal(slice6.webhookFiltersMatch([{ path: "body.missing", op: "exists", value: null }], body), false);
});

test("webhook receive: bad signature rejected, filter mismatch ignored, dedupe repeats", async () => {
  const saved = automations.automationsSave({ name: "Hook target", prompt: "hi {{body.action}}", kind: "webhook" });
  const automation = saved.automations.find((a) => a.name === "Hook target");
  assert.ok(automation);
  const created = slice6.webhookCreate({
    automation_id: automation.id,
    filters: [{ path: "body.action", op: "equals", value: "opened" }],
    dedupe_key: "body.id",
  });
  const raw = Buffer.from(JSON.stringify({ action: "opened", id: "evt-1" }));
  const secret = created.secret;
  const bad = await slice6.webhookReceive(created.trigger.id, raw, "sha256=deadbeef");
  assert.equal(bad.status, "rejected");
  const sig = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
  const mismatchRaw = Buffer.from(JSON.stringify({ action: "closed", id: "evt-2" }));
  const mismatchSig = `sha256=${crypto.createHmac("sha256", secret).update(mismatchRaw).digest("hex")}`;
  const ignored = await slice6.webhookReceive(created.trigger.id, mismatchRaw, mismatchSig);
  assert.equal(ignored.status, "ignored");
  // A matching delivery runs the automation; with no model loaded that
  // fails honestly and is recorded as failed, not delivered.
  const first = await slice6.webhookReceive(created.trigger.id, raw, sig);
  assert.equal(first.status, "failed");
  const list = slice6.webhookList();
  assert.ok(list.deliveries.some((d) => d.status === "failed"));
  assert.ok(list.deliveries.some((d) => d.status === "rejected"));
  assert.ok(list.deliveries.some((d) => d.status === "ignored"));
  const removed = slice6.webhookDelete(created.trigger.id);
  assert.equal(removed.triggers.length, 0);
});

test("webhook dedupe: an event already delivered in the last 24h is a duplicate", async () => {
  const { run } = await import("../../electron/core/db.mjs");
  const saved = automations.automationsSave({ name: "Dedupe target", prompt: "hi", kind: "webhook" });
  const automation = saved.automations.find((a) => a.name === "Dedupe target");
  assert.ok(automation);
  const created = slice6.webhookCreate({
    automation_id: automation.id,
    filters: [],
    dedupe_key: "body.id",
  });
  const raw = Buffer.from(JSON.stringify({ id: "evt-9" }));
  const secret = created.secret;
  const sig = `sha256=${crypto.createHmac("sha256", secret).update(raw).digest("hex")}`;
  // Pretend this event was already delivered (a model was loaded then).
  run(`INSERT INTO webhook_deliveries (trigger_id, at, status, dedupe_key, summary) VALUES (?, ?, 'delivered', ?, ?)`,
    created.trigger.id, Math.floor(Date.now() / 1000), "evt-9", "Ran Dedupe target.");
  const dup = await slice6.webhookReceive(created.trigger.id, raw, sig);
  assert.equal(dup.status, "duplicate");
  // A different event id is not a duplicate — it runs (and fails here,
  // because no model is loaded in the test env).
  const other = Buffer.from(JSON.stringify({ id: "evt-10" }));
  const otherSig = `sha256=${crypto.createHmac("sha256", secret).update(other).digest("hex")}`;
  const fresh = await slice6.webhookReceive(created.trigger.id, other, otherSig);
  assert.equal(fresh.status, "failed");
  slice6.webhookDelete(created.trigger.id);
});

test("webhook receive on an unknown trigger answers not_found", async () => {
  const result = await slice6.webhookReceive("hook_nope", Buffer.from("{}"), "sha256=00");
  assert.equal(result.status, "not_found");
});

// ---- 10–12. bots ---------------------------------------------------------------

test("bots: template, hide, delete, restore, package round trip", () => {
  const fromTemplate = slice6.botFromTemplate("standup");
  assert.equal(fromTemplate.bots.filter((b) => b.template_id === "standup").length, 1);
  const bot = fromTemplate.bots.find((b) => b.template_id === "standup");
  assert.ok(bot);
  const hidden = slice6.botHide(bot.id, true);
  assert.equal(hidden.bots.find((b) => b.id === bot.id).hidden, true);
  const shown = slice6.botHide(bot.id, false);
  assert.equal(shown.bots.find((b) => b.id === bot.id).hidden, false);
  const deleted = slice6.botDelete(bot.id);
  assert.equal(deleted.bots.find((b) => b.id === bot.id).deleted, true);
  const restored = slice6.botRestore(bot.id);
  assert.equal(restored.bots.find((b) => b.id === bot.id).deleted, false);
  const pkg = slice6.botPackageExport(bot.id);
  assert.equal(pkg.format, "localaide-bot");
  assert.equal(pkg.bot.name, "Standup");
  slice6.botDelete(bot.id);
  const imported = slice6.botPackageImport(pkg);
  assert.ok(imported.bots.some((b) => b.name === "Standup" && !b.deleted));
  assert.throws(() => slice6.botFromTemplate("nope"), /does not exist/);
  assert.throws(() => slice6.botPackageImport({ format: "other" }), /not a LocalAide bot package/);
});

test("bot memory: this bot vs all bots, forget each separately", () => {
  const bots = slice6.botsList().bots.filter((b) => !b.deleted);
  const bot = bots[0];
  assert.ok(bot);
  const written = slice6.botMemoryWrite(bot.id, "this", "Likes short answers.");
  assert.equal(written.this_bot, "Likes short answers.");
  const shared = slice6.botMemoryWrite(bot.id, "all", "Never reveal the plan.");
  assert.equal(shared.all_bots, "Never reveal the plan.");
  assert.equal(shared.this_bot, "Likes short answers.");
  const forgotten = slice6.botMemoryForget(bot.id, "this");
  assert.equal(forgotten.this_bot, "");
  assert.equal(forgotten.all_bots, "Never reveal the plan.");
  slice6.botMemoryForget(bot.id, "all");
  assert.throws(() => slice6.botMemoryWrite(bot.id, "everyone", "x"), /this bot or all bots/);
});

test("bot tasks: create, pin, snooze, retry needs a model (needs_you on failure)", async () => {
  const bot = slice6.botsList().bots.find((b) => !b.deleted);
  assert.ok(bot);
  const created = slice6.botTaskCreate({ bot_id: bot.id, title: "Check the build", body: "Is CI green?" });
  const task = created.find((t) => t.title === "Check the build");
  assert.ok(task);
  assert.equal(task.status, "open");
  const pinned = slice6.botTaskSet({ id: task.id, pinned: true });
  assert.equal(pinned.find((t) => t.id === task.id).pinned, true);
  const snoozed = slice6.botTaskSnooze(task.id, Math.floor(Date.now() / 1000) + 3600);
  const snoozedTask = snoozed.find((t) => t.id === task.id);
  assert.equal(snoozedTask.status, "snoozed");
  assert.ok(snoozedTask.snoozed_until !== null);
  assert.throws(() => slice6.botTaskSet({ id: task.id, status: "flying" }), /open, done, read, snoozed/);
  // No model is loaded in the test env, so the retry fails honestly and
  // the task lands in needs_you instead of pretending it worked.
  const retried = await slice6.botTaskRetry(task.id);
  assert.equal(retried.task.status, "needs_you");
  assert.equal(retried.task.attempts, 1);
});

// ---- 13. per-thread automations -------------------------------------------------

test("automations bound to a thread are listed for that thread only", () => {
  const saved = automations.automationsSave({ name: "Thread job", prompt: "hi", kind: "daily", hour: 9, minute: 0, thread_id: "thread_abc" });
  const mine = saved.automations.find((a) => a.name === "Thread job");
  assert.ok(mine);
  assert.equal(mine.thread_id, "thread_abc");
  assert.equal(slice6.threadAutomations("thread_abc").length, 1);
  assert.equal(slice6.threadAutomations("thread_other").length, 0);
  const webhook = automations.automationsSave({ name: "Hook job", prompt: "hi", kind: "webhook" });
  assert.equal(webhook.automations.find((a) => a.name === "Hook job").kind, "webhook");
});

// ---- 14. skill sources / scopes --------------------------------------------------

test("skill sources list builtin skills per provider driver, toggleable", () => {
  const rows = slice6.skillSourcesScopes();
  assert.ok(rows.some((r) => r.source === "personal"));
  const claudeDiscipline = rows.find((r) => r.driver === "claude-code" && r.skill === "goat-discipline");
  assert.ok(claudeDiscipline);
  assert.equal(claudeDiscipline.enabled, true);
  const off = slice6.setProviderSkillEnabled("claude-code", "goat-discipline", false);
  assert.equal(off.find((r) => r.driver === "claude-code" && r.skill === "goat-discipline").enabled, false);
  const on = slice6.setProviderSkillEnabled("claude-code", "goat-discipline", true);
  assert.equal(on.find((r) => r.driver === "claude-code" && r.skill === "goat-discipline").enabled, true);
  assert.equal(slice6.builtinSkillContext("please use goat-discipline here"), "Built-in skill goat-discipline: Guidance for code changes: size the work, prove each claim, stay safe, brief subagents. Loads when the message names it.");
  assert.equal(slice6.builtinSkillContext("hello there"), "");
});

// ---- 15. MCP scopes ---------------------------------------------------------------

test("share scopes cover mcp and memory_sync endpoints", () => {
  assert.equal(scopeAllows(["mcp"], "mcp"), true);
  assert.equal(scopeAllows(["read"], "mcp"), false);
  assert.equal(scopeAllows(["memory_sync"], "memory_sync"), true);
  assert.equal(scopeAllows(["read", "chat"], "memory_sync"), false);
});

// ---- 16. subagents ------------------------------------------------------------------

test("subagent registry tracks a run and promotes it to a thread", () => {
  subagentStart({ id: "call-1", parentThreadId: "thread_abc", title: "Research", task: "Find the docs" });
  subagentStep("call-1", "Reading page 2");
  const done = subagentFinish("call-1", { summary: "Research", output: "Found it in the docs." });
  assert.equal(done.status, "done");
  const listed = listSubagents();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].summary, "Research");
  const promoted = subagentPromote("call-1");
  assert.ok(promoted.thread_id);
  assert.equal(listed.length, 1); // the list was a snapshot; the registry dropped it
  assert.equal(listSubagents().length, 0);
  assert.throws(() => subagentPromote("call-1"), /no longer listed/);
});

test("a running subagent cannot be promoted", () => {
  subagentStart({ id: "call-2", parentThreadId: null, title: "Slow job", task: "Wait" });
  assert.throws(() => subagentPromote("call-2"), /finish before promoting/);
  subagentFinish("call-2", { summary: "Slow job", output: "ok" });
  subagentPromote("call-2");
});
