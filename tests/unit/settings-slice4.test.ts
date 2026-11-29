import assert from "node:assert/strict";
import { test } from "node:test";
import { searchSettings } from "../../src/lib/settingsSearch.ts";
import {
  archiveIn,
  archivedIdsSorted,
  parseArchived,
  unarchiveIn,
} from "../../src/lib/archivedThreads.ts";
import {
  customThemeCssVars,
  parseCustomThemesImport,
  validateCustomTheme,
} from "../../src/lib/customThemes.ts";
import {
  clearProjectDefault,
  setProjectDefault,
  setProjectSystemPrompt,
} from "../../src/lib/projectDefaults.ts";
import { projectOverrideSummary, resolveScoped, scopeOf } from "../../src/lib/settingsScope.ts";
import {
  betweenPartVisible,
  normalizeBetaSettings,
  toolPartVisible,
} from "../../src/lib/betaSettings.ts";
import {
  normalizeBeta,
  normalizeDecisionInbox,
  normalizeGoatBot,
  normalizeOnboarding,
  normalizeSnapshotSettings,
  normalizeSourceControl,
  parseCustomThemesImport as parseBackendImport,
  validThemeValue,
  validateCustomTheme as validateBackendTheme,
  validateSourceControlHost,
} from "../../electron/services/slice4.mjs";

// ---- settings search -------------------------------------------------------

test("settings search: one word finds its row, title matches rank first", () => {
  const hits = searchSettings("guest links");
  assert.equal(hits[0]?.id, "guest-links");
  assert.equal(hits[0]?.section, "beta");
  assert.ok(searchSettings("quiet hours").some((h) => h.id === "decision-inbox"));
  assert.ok(searchSettings("snapshot").some((h) => h.id === "snapshots"));
  assert.ok(searchSettings("theme editor").some((h) => h.id === "custom-themes"));
});

test("settings search: every word must match, and nothing matches nonsense", () => {
  assert.deepEqual(searchSettings(""), []);
  assert.deepEqual(searchSettings("zxqv wobble"), []);
  assert.ok(searchSettings("tool call").length >= 1);
  assert.ok(!searchSettings("tool banana").some((h) => h.id === "tool-call-visibility"));
});

// ---- archived threads ------------------------------------------------------

test("archived threads: parse tolerates junk, archive/restore round-trip", () => {
  assert.deepEqual(parseArchived(null), {});
  assert.deepEqual(parseArchived("not json"), {});
  assert.deepEqual(parseArchived('{"a": 5, "b": "x"}'), { a: 5 });
  const one = archiveIn({}, "t1", 100);
  assert.deepEqual(one, { t1: 100 });
  const two = archiveIn(one, "t2", 200);
  assert.deepEqual(archivedIdsSorted(two), ["t2", "t1"]);
  assert.deepEqual(unarchiveIn(two, "t2"), { t1: 100 });
  assert.deepEqual(unarchiveIn(two, "missing"), two);
});

// ---- custom themes (renderer) ----------------------------------------------

const goodTheme = {
  id: "midnight",
  name: "Midnight",
  base: "dark",
  colors: { bg: "#141414", surface: "#212121", text: "#ececec", accent: "#339cff" },
};

test("custom themes: validate accepts a good theme, rejects bad colors", () => {
  assert.deepEqual(validateCustomTheme(goodTheme), goodTheme);
  assert.throws(() => validateCustomTheme({ ...goodTheme, colors: { ...goodTheme.colors, accent: "blue" } }), /hex color/);
  assert.throws(() => validateCustomTheme({ ...goodTheme, name: "  " }), /name/);
  assert.throws(() => validateCustomTheme({ ...goodTheme, base: "sepia" }), /Dark or Light/);
});

test("custom themes: import parses an array, rejects junk and duplicates ids", () => {
  const imported = parseCustomThemesImport(JSON.stringify([goodTheme]));
  assert.equal(imported.length, 1);
  assert.equal(imported[0].id, "midnight");
  assert.throws(() => parseCustomThemesImport("nope"), /JSON/);
  assert.throws(() => parseCustomThemesImport(JSON.stringify([])), /1 to 20/);
  const dupes = parseCustomThemesImport(JSON.stringify([goodTheme, goodTheme]));
  assert.notEqual(dupes[0].id, dupes[1].id);
});

test("custom themes: css vars override the base palette", () => {
  const vars = customThemeCssVars(goodTheme);
  assert.equal(vars["--color-ink-950"], "#141414");
  assert.equal(vars["--color-ink-800"], "#212121");
  assert.equal(vars["--color-ember-500"], "#339cff");
});

// ---- project defaults + scope ----------------------------------------------

test("project defaults: system prompt is set, cleared, and dropped with the project", () => {
  let all = setProjectDefault({}, "/proj", "local:phi", "low");
  all = setProjectSystemPrompt(all, "/proj", "  Be terse. ");
  assert.equal(all["/proj"].system_prompt, "Be terse.");
  assert.deepEqual(projectOverrideSummary(all["/proj"]), { model: true, effort: true, systemPrompt: true });
  all = setProjectSystemPrompt(all, "/proj", "   ");
  assert.equal(all["/proj"].system_prompt, undefined);
  assert.deepEqual(projectOverrideSummary(all["/proj"]), { model: true, effort: true, systemPrompt: false });
  assert.deepEqual(clearProjectDefault(all, "/proj"), {});
  // No project, no change.
  assert.deepEqual(setProjectSystemPrompt(all, "/ghost", "hi"), all);
});

test("settings scope: project wins when set, global otherwise", () => {
  assert.equal(scopeOf(null), "global");
  assert.equal(scopeOf(undefined), "global");
  assert.equal(scopeOf("x"), "project");
  assert.deepEqual(resolveScoped("g", null), { value: "g", scope: "global" });
  assert.deepEqual(resolveScoped("g", "p"), { value: "p", scope: "project" });
});

// ---- beta settings -----------------------------------------------------------

test("beta: normalize falls back to defaults on unknown values", () => {
  assert.deepEqual(normalizeBetaSettings({}), {
    working_shelf: false,
    tool_call_visibility: "showAll",
    guest_links_enabled: false,
  });
  const kept = normalizeBetaSettings({ working_shelf: true, tool_call_visibility: "zen", guest_links_enabled: true });
  assert.equal(kept.tool_call_visibility, "zen");
  assert.equal(normalizeBetaSettings({ tool_call_visibility: "loud" }).tool_call_visibility, "showAll");
});

test("beta: tool-call visibility hides the right parts, approvals always show", () => {
  assert.equal(toolPartVisible("showAll", "done", false), true);
  assert.equal(toolPartVisible("hideSuccessful", "done", false), false);
  assert.equal(toolPartVisible("hideSuccessful", "failed", false), true);
  assert.equal(toolPartVisible("hideAll", "failed", false), false);
  assert.equal(toolPartVisible("hideAll", "done", true), true);
  assert.equal(toolPartVisible("zen", "running", false), false);
  assert.equal(betweenPartVisible("zen"), false);
  assert.equal(betweenPartVisible("hideAll"), true);
});

// ---- backend validators (electron/services/slice4.mjs) ----------------------

test("backend beta: bad visibility throws, patch merges over current", () => {
  assert.throws(() => normalizeBeta({ tool_call_visibility: "loud" }), /Tool-call visibility/);
  const merged = normalizeBeta({ working_shelf: true }, { working_shelf: false, tool_call_visibility: "zen", guest_links_enabled: true });
  assert.deepEqual(merged, { working_shelf: true, tool_call_visibility: "zen", guest_links_enabled: true });
});

test("backend snapshots: shortcut must be a key combination", () => {
  assert.throws(() => normalizeSnapshotSettings({ shortcut: "" }), /shortcut/);
  assert.equal(normalizeSnapshotSettings({ enabled: false }).shortcut, "CommandOrControl+Shift+S");
});

test("backend themes: validate + import + theme value resolution", () => {
  assert.deepEqual(validateBackendTheme(goodTheme), goodTheme);
  assert.equal(parseBackendImport(JSON.stringify([goodTheme])).length, 1);
  assert.equal(validThemeValue("system", []), "system");
  assert.equal(validThemeValue("custom:midnight", [goodTheme]), "custom:midnight");
  assert.equal(validThemeValue("custom:missing", [goodTheme]), null);
  assert.equal(validThemeValue("sepia", []), null);
});

test("backend source control: host validation rejects bad provider and url", () => {
  assert.throws(() => validateSourceControlHost({ provider: "svn", label: "x" }), /Pick a host/);
  assert.throws(() => validateSourceControlHost({ provider: "github", label: "x", base_url: "ftp://x" }), /http/);
  const host = validateSourceControlHost({ provider: "github", label: "Work", username: "omarjson" });
  assert.equal(host.provider, "github");
  assert.equal(host.base_url, null);
  assert.throws(() => normalizeSourceControl({ hosts: new Array(21).fill({ provider: "github", label: "x" }) }), /at most 20/);
});

test("backend goatbot/decision-inbox/onboarding: bad values throw, defaults apply", () => {
  assert.throws(() => normalizeGoatBot({ status_message: "x".repeat(141) }), /140/);
  assert.equal(normalizeGoatBot({}).alert_on_mention, true);
  assert.throws(() => normalizeDecisionInbox({ route_to: "email" }), /chat or to notifications/);
  assert.throws(() => normalizeDecisionInbox({ quiet_start: "25:00" }), /24-hour/);
  assert.deepEqual(normalizeDecisionInbox({ quiet_hours: true }), {
    notify_on_question: true,
    notify_on_deadline: true,
    route_to: "chat",
    quiet_hours: true,
    quiet_start: "22:00",
    quiet_end: "08:00",
  });
  assert.deepEqual(normalizeOnboarding({}), { telemetry_consent: null, memory_sharing: "local-only" });
  assert.deepEqual(normalizeOnboarding({ memory_sharing: "off" }), { telemetry_consent: null, memory_sharing: "off" });
  assert.throws(() => normalizeOnboarding({ memory_sharing: "shared" }), /local-only, or off/);
});
