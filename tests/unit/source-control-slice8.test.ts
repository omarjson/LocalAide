// Slice 8: source control, decision inbox, PRs. Pure-module tests
// (remote parsing, host facts, validators, quiet hours) plus decision
// store tests against a temp LOCALAIDE_HOME, and a live public read of the
// GitHub API (no token) for the PR list shape.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-slice8-"));
process.env.LOCALAIDE_HOME = tmpHome;
process.env.HOME = tmpHome;

const slice8 = await import("../../electron/services/slice8.mjs");
const { parseRemoteUrl, parseRemotes, providerForHost, hostApiBase, hostSupport, validateDecisionItem, isQuietNow } = slice8;
const sourceControl = await import("../../electron/services/sourceControl.mjs");
const decisionInbox = await import("../../electron/services/decisionInbox.mjs");
const slice4 = await import("../../electron/services/slice4.mjs");

// ---- 1. remote URLs ----------------------------------------------------------

test("remote URLs: ssh + https parse into host/owner/repo", () => {
  assert.deepEqual(parseRemoteUrl("git@github.com:omarjson/LocalAide.git"), { host: "github.com", owner: "omarjson", repo: "LocalAide" });
  assert.deepEqual(parseRemoteUrl("https://github.com/omarjson/LocalAide"), { host: "github.com", owner: "omarjson", repo: "LocalAide" });
  assert.deepEqual(parseRemoteUrl("https://gitlab.com/group/sub/project.git"), { host: "gitlab.com", owner: "group", repo: "sub" });
  assert.equal(parseRemoteUrl("not a url"), null);
  assert.equal(parseRemoteUrl(""), null);
  assert.equal(parseRemoteUrl(null), null);
});

test("remote URLs: provider guessed from hostname", () => {
  assert.equal(providerForHost("github.com"), "github");
  assert.equal(providerForHost("gitlab.com"), "gitlab");
  assert.equal(providerForHost("bitbucket.org"), "bitbucket");
  assert.equal(providerForHost("dev.azure.com"), "azure");
  assert.equal(providerForHost("git.cafe"), "gitcafe");
  assert.equal(providerForHost("forgejo.example.com"), null);
});

test("remote URLs: git remote -v parses fetch lines only", () => {
  const out = "origin\tgit@github.com:omarjson/LocalAide.git (fetch)\norigin\tgit@github.com:omarjson/LocalAide.git (push)\nupstream\thttps://github.com/other/repo.git (fetch)\n";
  const remotes = parseRemotes(out);
  assert.equal(remotes.length, 2);
  assert.deepEqual(remotes[0].identity, { host: "github.com", owner: "omarjson", repo: "LocalAide" });
  assert.deepEqual(remotes[1].identity, { host: "github.com", owner: "other", repo: "repo" });
});

// ---- 2. host facts -----------------------------------------------------------

test("host facts: all seven providers known, GitHub fully wired", () => {
  assert.deepEqual(slice8.SOURCE_CONTROL_PROVIDERS, ["github", "gitlab", "bitbucket", "azure", "forgejo", "gitcafe", "cursor-origin"]);
  assert.ok(slice8.HOST_CAPABILITIES.github.ops.includes("stack"));
  assert.ok(slice8.HOST_CAPABILITIES.github.ops.includes("review"));
  assert.equal(hostApiBase({ provider: "github" }), "https://api.github.com");
  assert.equal(hostApiBase({ provider: "gitlab" }), "https://gitlab.com/api/v4");
  assert.equal(hostApiBase({ provider: "gitlab", base_url: "https://git.example.com" }), "https://git.example.com/api/v4");
  assert.equal(hostApiBase({ provider: "gitcafe" }), null);
  assert.equal(hostApiBase({ provider: "cursor-origin" }), null);
  assert.equal(hostApiBase({ provider: "forgejo" }), null);
  assert.equal(hostApiBase({ provider: "forgejo", base_url: "https://code.example.com" }), "https://code.example.com/api/v1");
});

test("host facts: unsupported hosts say why, supported ones list ops", () => {
  const gitcafe = hostSupport({ provider: "gitcafe" });
  assert.equal(gitcafe.supported, false);
  assert.match(gitcafe.reason, /no public API/);
  const github = hostSupport({ provider: "github" });
  assert.equal(github.supported, true);
  assert.ok(github.ops.includes("merge"));
  const azureNoOrg = hostSupport({ provider: "azure" });
  assert.equal(azureNoOrg.supported, false);
});

// ---- 3. validators -----------------------------------------------------------

test("decision items: kinds, titles, deadlines and routing validate", () => {
  const item = validateDecisionItem({ kind: "decision", title: " Ship it? ", options: ["Yes", "No"], deadline_at: 1790000000 });
  assert.equal(item.status, "pending");
  assert.equal(item.title, "Ship it?");
  assert.deepEqual(item.options, ["Yes", "No"]);
  assert.throws(() => validateDecisionItem({ kind: "approval", title: "x" }), /not stored/);
  assert.throws(() => validateDecisionItem({ kind: "decision", title: "  " }), /title/);
  assert.throws(() => validateDecisionItem({ kind: "handoff", title: "x", routed_to: "nowhere" }), /routes to/);
  assert.equal(validateDecisionItem({ kind: "handoff", title: "x", routed_to: "parent" }).routed_to, "parent");
});

test("quiet hours: overnight window wraps midnight", () => {
  const prefs = { quiet_hours: true, quiet_start: "22:00", quiet_end: "08:00" };
  const at = (h, m) => new Date(2026, 10, 29, h, m);
  assert.equal(isQuietNow(prefs, at(23, 0)), true);
  assert.equal(isQuietNow(prefs, at(2, 0)), true);
  assert.equal(isQuietNow(prefs, at(12, 0)), false);
  assert.equal(isQuietNow({ ...prefs, quiet_hours: false }, at(23, 0)), false);
  assert.equal(isQuietNow({ quiet_hours: true, quiet_start: "09:00", quiet_end: "17:00" }, at(12, 0)), true);
  assert.equal(isQuietNow({ quiet_hours: true, quiet_start: "09:00", quiet_end: "17:00" }, at(18, 0)), false);
});

test("goatbot settings: slack bindings validate, live always false", () => {
  const settings = slice4.normalizeGoatBot({
    slack_bindings: [{ channel_id: "C0123456789", channel_name: "general", bot_id: "bot_1", enabled: true, live: true }],
  });
  assert.equal(settings.slack_bindings.length, 1);
  assert.equal(settings.slack_bindings[0].live, false);
  assert.equal(settings.slack_bindings[0].channel_id, "C0123456789");
  assert.throws(() => slice4.normalizeGoatBot({ slack_bindings: [{ channel_id: "bad id!", bot_id: "b" }] }), /channel id/);
  assert.throws(() => slice4.normalizeGoatBot({ slack_bindings: [{ channel_id: "C123", bot_id: "" }] }), /bot/);
  assert.deepEqual(slice4.normalizeGoatBot({}).slack_bindings, []);
});

test("source control settings: cursor-origin is now a valid provider", () => {
  const settings = slice4.normalizeSourceControl({ hosts: [{ provider: "cursor-origin", label: "Cursor" }] });
  assert.equal(settings.hosts[0].provider, "cursor-origin");
  assert.throws(() => slice4.normalizeSourceControl({ hosts: [{ provider: "svn", label: "x" }] }), /Pick a host/);
});

// ---- 4. decision store -------------------------------------------------------

test("decision store: create, list pending-first, answer appends to thread", async () => {
  const created = decisionInbox.createDecisionItem({
    kind: "decision", title: "Pick the merge method", detail: "squash or merge?", options: ["Squash", "Merge"],
  });
  assert.equal(created.status, "pending");
  const listed = decisionInbox.listDecisionItems();
  assert.ok(listed.some((i) => i.id === created.id));
  const answered = decisionInbox.answerDecisionItem(created.id, "Squash");
  assert.equal(answered.status, "answered");
  assert.equal(answered.answer, "Squash");
  assert.throws(() => decisionInbox.answerDecisionItem(created.id, "Merge"), /already answered/);
  assert.throws(() => decisionInbox.answerDecisionItem("dec_nope", "x"), /no longer/);
  const cleared = decisionInbox.clearAnsweredDecisions();
  assert.ok(!cleared.some((i) => i.id === created.id));
});

// ---- 5. local git discovery --------------------------------------------------

test("discover: this repo's own remotes parse to omarjson/LocalAide", async () => {
  const found = await sourceControl.scDiscover(process.cwd());
  assert.equal(found.identity?.owner, "omarjson");
  assert.equal(found.identity?.repo, "LocalAide");
  assert.equal(found.provider_guess, "github");
  // CI checks out a tag (detached HEAD), so there is no current branch
  // there; on a normal checkout it is the checked-out branch. Assert the
  // reported branch matches HEAD's real state either way.
  let expectedBranch = null;
  try {
    expectedBranch = execFileSync("git", ["symbolic-ref", "--quiet", "--short", "HEAD"], { encoding: "utf8", cwd: process.cwd() }).trim() || null;
  } catch {
    expectedBranch = null;
  }
  assert.equal(found.branch, expectedBranch);
  assert.ok(found.remotes.some((r) => r.name === "origin"));
  await assert.rejects(() => sourceControl.scDiscover("/definitely/not/a/folder"), /does not exist/);
});

test("discover: a non-repo folder fails plainly", async () => {
  await assert.rejects(() => sourceControl.scDiscover(tmpHome), /git rev-parse/);
});

// ---- 6. live GitHub read (public, no token) ----------------------------------

test("live GitHub: public PR list for omarjson/LocalAide parses", async (t) => {
  const base = "https://api.github.com";
  const response = await fetch(`${base}/repos/omarjson/LocalAide/pulls?state=all&per_page=5`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "LocalAide" },
    signal: AbortSignal.timeout(20_000),
  });
  // Unauthenticated reads share the runner's egress-IP rate limit, so
  // GitHub can answer 403/429 with nothing to parse. That is the
  // network's state, not a product failure — skip instead of failing.
  if (response.status === 403 || response.status === 429) {
    t.skip(`GitHub rate-limited this unauthenticated read (HTTP ${response.status}).`);
    return;
  }
  assert.equal(response.status, 200);
  const rows = await response.json();
  assert.ok(Array.isArray(rows));
  // The shape the normalizer reads: number, title, state, head/base refs.
  for (const row of rows) {
    assert.equal(typeof row.number, "number");
    assert.equal(typeof row.title, "string");
    assert.equal(typeof row.head.ref, "string");
    assert.equal(typeof row.base.ref, "string");
  }
  // And the unauthenticated rate limit still has room (sanity, not a claim).
  assert.ok(Number(response.headers.get("x-ratelimit-remaining") ?? 1) > 0);
});

// Keep the temp home tidy when the runner reuses /tmp.
test("cleanup: temp home is removable", () => {
  execFileSync("rm", ["-rf", tmpHome]);
  assert.equal(fs.existsSync(tmpHome), false);
});
