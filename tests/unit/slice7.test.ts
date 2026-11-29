// Slice 7: voice consent, guest share links, server-update staging,
// provider updates. Pure-module tests plus staging tests against a temp
// LOCALAIDE_HOME (set before the dynamic import) with a stubbed fetch.
import assert from "node:assert/strict";
import { test } from "node:test";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-slice7-"));
process.env.LOCALAIDE_HOME = tmpHome;

const {
  GUEST_LINK_MAX_REPLIES,
  GUEST_LINK_TTL_MS,
  SERVER_UPDATE_BLOCKED,
  cleanGuestReply,
  compareLlamaBuild,
  compareSemver,
  driverUpdateRow,
  engineUpdateRow,
  findGuestLink,
  guestLinkCanReply,
  guestLinkLive,
  guestLinkPublic,
  guestLinkUrl,
  newGuestLink,
  parseSemver,
  parseSha256Sums,
  pickReleaseAsset,
  validateStageRecord,
} = await import("../../electron/services/slice7.mjs");
const { grantVoice, readVoiceGrant, revokeVoiceGrant, voiceGrantStatus, isVoiceGrantCurrent } =
  await import("../../src/lib/voiceGrant.ts");
const updates = await import("../../electron/services/updates.mjs");
const providerUpdates = await import("../../electron/services/providerUpdates.mjs");

// ---- 1. voice grant ------------------------------------------------------------

const fakeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, v); },
    removeItem: (k) => { map.delete(k); },
  };
};

test("voice grant: none → granted → revoked → granted again", () => {
  const store = fakeStorage();
  assert.equal(voiceGrantStatus(store), "none");
  assert.equal(readVoiceGrant(store), null);
  const grant = grantVoice(store);
  assert.ok(grant?.id);
  assert.equal(voiceGrantStatus(store), "granted");
  assert.equal(readVoiceGrant(store)?.id, grant.id);
  assert.ok(isVoiceGrantCurrent(grant, store));
  assert.ok(revokeVoiceGrant(store));
  assert.equal(voiceGrantStatus(store), "revoked");
  assert.equal(readVoiceGrant(store), null);
  assert.ok(!isVoiceGrantCurrent(grant, store));
  const grant2 = grantVoice(store);
  assert.equal(voiceGrantStatus(store), "granted");
  assert.notEqual(grant2.id, grant.id);
});

test("voice grant: a corrupt stored value reads as no grant", () => {
  const store = fakeStorage();
  store.setItem("localaide-voice-grant:v1", "{not json");
  assert.equal(readVoiceGrant(store), null);
  assert.equal(voiceGrantStatus(store), "none");
  store.setItem("localaide-voice-grant:v1", JSON.stringify({ id: 42, granted_at: "soon" }));
  assert.equal(readVoiceGrant(store), null);
});

test("voice grant: revoking with no grant still records the revoked state", () => {
  const store = fakeStorage();
  assert.ok(revokeVoiceGrant(store));
  assert.equal(voiceGrantStatus(store), "revoked");
});

// ---- 2. guest share links ------------------------------------------------------

test("guest link: 24h TTL, token stored as hash only, URL built from the share base", () => {
  const { link, token } = newGuestLink({ thread_id: "t_abc123", label: "My guest" }, Date.now());
  assert.equal(link.thread_id, "t_abc123");
  assert.equal(link.label, "My guest");
  assert.equal(link.expires_at - link.created_at, Math.floor(GUEST_LINK_TTL_MS / 1000));
  assert.equal(link.revoked, false);
  assert.equal(link.replies_used, 0);
  assert.match(token, /^[0-9a-f]{48}$/);
  assert.equal(link.token_hash, crypto.createHash("sha256").update(token).digest("hex"));
  assert.equal("token" in link, false);
  assert.equal(guestLinkUrl("https://example.trycloudflare.com/", token), `https://example.trycloudflare.com/guest?g=${token}`);
  assert.equal(guestLinkUrl(null, token), null);
  const pub = guestLinkPublic(link);
  assert.equal("token_hash" in pub, false);
  assert.equal(pub.thread_id, "t_abc123");
});

test("guest link: creation rejects a bad thread id and a missing label falls back", () => {
  assert.throws(() => newGuestLink({ thread_id: "../escape" }), /Pick a conversation/);
  assert.throws(() => newGuestLink({ thread_id: "" }), /Pick a conversation/);
  const { link } = newGuestLink({ thread_id: "t_ok" });
  assert.equal(link.label, "Guest link");
});

test("guest link: find matches the token, refuses expired, revoked and wrong tokens", () => {
  const now = Math.floor(Date.now() / 1000);
  const { link, token } = newGuestLink({ thread_id: "t_1" });
  const links = [link];
  assert.equal(findGuestLink(links, token, now)?.id, link.id);
  assert.equal(findGuestLink(links, "0".repeat(48), now), null);
  assert.equal(findGuestLink(links, "not-a-token", now), null);
  assert.equal(findGuestLink(links, token, link.expires_at), null);
  assert.equal(findGuestLink([{ ...link, revoked: true }], token, now), null);
  assert.ok(guestLinkLive(link, now));
  assert.ok(!guestLinkLive({ ...link, revoked: true }, now));
});

test("guest reply: validated length, quota of 50 replies", () => {
  assert.equal(cleanGuestReply({ message: "  hello  " }), "hello");
  assert.throws(() => cleanGuestReply({ message: "   " }), /Write a message/);
  assert.throws(() => cleanGuestReply({ message: "x".repeat(4001) }), /at most 4000/);
  const { link } = newGuestLink({ thread_id: "t_1" });
  assert.ok(guestLinkCanReply(link));
  assert.ok(!guestLinkCanReply({ ...link, replies_used: GUEST_LINK_MAX_REPLIES }));
  assert.ok(!guestLinkCanReply({ ...link, revoked: true }));
});

// ---- 3. versions ------------------------------------------------------------------

test("semver: parsed from a version line, compared dotted-numeric", () => {
  assert.equal(parseSemver("2.1.332 (Claude Code)"), "2.1.332");
  assert.equal(parseSemver("codex-cli 0.172.0"), "0.172.0");
  assert.equal(parseSemver("no version here"), null);
  assert.equal(compareSemver("2.1.332", "2.1.333"), -1);
  assert.equal(compareSemver("2.1.333", "2.1.332"), 1);
  assert.equal(compareSemver("2.1.332", "2.1.332"), 0);
  assert.equal(compareSemver("0.172.0", "0.9.0"), 1);
});

test("llama builds compare numerically on the number after b", () => {
  assert.equal(compareLlamaBuild("b12359", "b12360"), -1);
  assert.equal(compareLlamaBuild("b12360", "b12359"), 1);
  assert.equal(compareLlamaBuild("b12359", "b12359"), 0);
  assert.equal(compareLlamaBuild("b12359", "latest"), null);
});

test("SHA256SUMS parses both `hash  file` and `hash *file` lines", () => {
  const sums = parseSha256Sums(
    `${"a".repeat(64)}  LocalAide-0.2.5.dmg\n${"b".repeat(64)} *LocalAide-0.2.5.AppImage\nnot a line\n`,
  );
  assert.equal(sums.get("LocalAide-0.2.5.dmg"), "a".repeat(64));
  assert.equal(sums.get("LocalAide-0.2.5.AppImage"), "b".repeat(64));
  assert.equal(sums.size, 2);
});

test("release asset picker: one installer per platform, checksum file found", () => {
  const assets = [
    { name: "LocalAide-0.2.5.dmg", size: 1, url: "u1" },
    { name: "LocalAide-0.2.5-arm64.dmg", size: 2, url: "u2" },
    { name: "LocalAide-0.2.5-x64.exe", size: 3, url: "u3" },
    { name: "LocalAide-0.2.5.AppImage", size: 4, url: "u4" },
    { name: "SHA256SUMS", size: 5, url: "u5" },
  ];
  assert.equal(pickReleaseAsset(assets, "darwin", "arm64").asset.name, "LocalAide-0.2.5-arm64.dmg");
  assert.equal(pickReleaseAsset(assets, "darwin", "x64").asset.name, "LocalAide-0.2.5.dmg");
  assert.equal(pickReleaseAsset(assets, "win32", "x64").asset.name, "LocalAide-0.2.5-x64.exe");
  assert.equal(pickReleaseAsset(assets, "linux", "x64").asset.name, "LocalAide-0.2.5.AppImage");
  assert.equal(pickReleaseAsset(assets, "linux", "x64").checksum.name, "SHA256SUMS");
  const none = pickReleaseAsset([{ name: "LocalAide-0.2.5.dmg", size: 1, url: "u1" }], "linux", "x64");
  assert.equal(none.asset, null);
  assert.match(none.reason ?? "", /Linux AppImage/);
});

test("stage record: cleaned, unknown state rejected", () => {
  const record = validateStageRecord({ state: "staged", version: "9.9.9", tag: "9.9.9", asset_name: "a.AppImage", asset_size: 12, downloaded_bytes: 12, error: null, updated_at: 7 });
  assert.equal(record.state, "staged");
  assert.equal(record.version, "9.9.9");
  assert.equal(validateStageRecord({ state: "installing" }), null);
  assert.equal(validateStageRecord(null), null);
  assert.equal(validateStageRecord({ state: "failed", error: "boom" }).error, "boom");
});

// ---- 4. provider update rows -------------------------------------------------------

test("driver row: a newer npm version is claimed, same is newest, no feed says so", () => {
  const base = { id: "claude-code", label: "Claude Code", binary: "claude", version: "2.1.100 (Claude Code)", available: true, reason: null };
  const newer = driverUpdateRow(base, "2.1.332");
  assert.equal(newer.installed_version, "2.1.100");
  assert.equal(newer.latest_version, "2.1.332");
  assert.equal(newer.update_available, true);
  assert.equal(newer.source, "npm:@anthropic-ai/claude-code");
  assert.match(newer.note, /npm install -g/);
  assert.equal(driverUpdateRow(base, "2.1.100").update_available, false);
  assert.match(driverUpdateRow(base, "2.1.100").note, /Newest/);
  const cursor = driverUpdateRow({ id: "cursor", label: "Cursor", binary: "cursor-agent", version: "1.2.3", available: true, reason: null }, null);
  assert.equal(cursor.latest_version, null);
  assert.equal(cursor.update_available, false);
  assert.equal(cursor.source, null);
  assert.match(cursor.note, /no public release feed/);
  const missing = driverUpdateRow({ id: "codex", label: "Codex", binary: "codex", version: null, available: false, reason: "Install the `codex` CLI." }, "0.172.0");
  assert.equal(missing.update_available, false);
  assert.equal(missing.note, "Install the `codex` CLI.");
  const unreadable = driverUpdateRow({ ...base, version: "something odd" }, "2.1.332");
  assert.equal(unreadable.installed_version, null);
  assert.equal(unreadable.update_available, false);
  assert.match(unreadable.note, /could not be read/);
});

test("engine row: a newer upstream build is reported but never installable on its own", () => {
  const row = engineUpdateRow("b12359", "b12360");
  assert.equal(row.update_available, true);
  assert.equal(row.latest_version, "b12360");
  assert.match(row.note, /pinned per LocalAide release/);
  assert.equal(engineUpdateRow("b12359", "b12359").update_available, false);
  assert.equal(engineUpdateRow("b12359", null).latest_version, null);
  assert.match(engineUpdateRow("b12359", null).note, /did not answer/);
  // Upstream moved to vX.Y.Z tags (v1.1.0, Nov 2026): the feed answered,
  // but the schemes cannot be compared — so no update is claimed.
  const reschemed = engineUpdateRow("b12359", "v1.1.0");
  assert.equal(reschemed.latest_version, "v1.1.0");
  assert.equal(reschemed.update_available, false);
  assert.match(reschemed.note, /different scheme/);
});

// ---- 5. server update: install refusal + staging with a stub feed -------------------

test("server update install always refuses with the unsigned-builds reason", () => {
  assert.equal(updates.serverUpdateStatus().install_blocked, SERVER_UPDATE_BLOCKED);
  assert.throws(
    () => updates.serverUpdateInstall(),
    (e) => e instanceof Error && e.message === SERVER_UPDATE_BLOCKED,
  );
  assert.equal(updates.serverUpdateStatus().stage, "idle");
});

const releaseStub = (tag, assetName, assetBytes, sumsText) => {
  const sums = sumsText ?? `${crypto.createHash("sha256").update(assetBytes).digest("hex")}  ${assetName}\n`;
  const release = {
    tag_name: `v${tag}`,
    body: "notes",
    assets: [
      { name: assetName, size: assetBytes.length, browser_download_url: "https://example.invalid/asset" },
      { name: "SHA256SUMS", size: sums.length, browser_download_url: "https://example.invalid/sums" },
    ],
  };
  return async (url) => {
    if (String(url).includes("api.github.com/repos/omarjson/LocalAide/releases/latest")) {
      return new Response(JSON.stringify(release), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (String(url) === "https://example.invalid/asset") {
      return new Response(assetBytes, { status: 200, headers: { "Content-Type": "application/octet-stream", "Content-Length": String(assetBytes.length) } });
    }
    if (String(url) === "https://example.invalid/sums") {
      return new Response(sums, { status: 200, headers: { "Content-Type": "text/plain" } });
    }
    return new Response("not found", { status: 404 });
  };
};

test("server update check names the candidate and its asset for this computer", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = releaseStub("9.9.9", "LocalAide-9.9.9.AppImage", Buffer.from("fake-asset"));
  try {
    const check = await updates.serverUpdateCheck();
    assert.equal(check.update_available, true);
    assert.equal(check.latest_version, "9.9.9");
    assert.equal(check.candidate.asset_name, "LocalAide-9.9.9.AppImage");
    assert.equal(check.candidate.has_checksum, true);
    assert.equal(check.install_blocked, SERVER_UPDATE_BLOCKED);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("server update stage downloads, verifies the checksum and records staged", async () => {
  const realFetch = globalThis.fetch;
  const assetBytes = Buffer.from("staged-asset-bytes");
  globalThis.fetch = releaseStub("9.9.9", "LocalAide-9.9.9.AppImage", assetBytes);
  try {
    const stages = [];
    const record = await updates.serverUpdateStage((event) => stages.push(event.stage));
    assert.equal(record.state, "staged");
    assert.equal(record.version, "9.9.9");
    assert.equal(record.asset_name, "LocalAide-9.9.9.AppImage");
    assert.ok(stages.includes("downloading"));
    const stagedFile = path.join(tmpHome, "updates", "9.9.9", "LocalAide-9.9.9.AppImage");
    assert.deepEqual(fs.readFileSync(stagedFile), assetBytes);
    assert.equal(updates.serverUpdateStatus().stage, "staged");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("server update stage refuses when the checksum does not cover the asset", async () => {
  const realFetch = globalThis.fetch;
  const assetBytes = Buffer.from("other-asset-bytes");
  globalThis.fetch = releaseStub("9.9.8", "LocalAide-9.9.8.AppImage", assetBytes, `${"c".repeat(64)}  some-other-file.dmg\n`);
  try {
    const record = await updates.serverUpdateStage(() => {});
    assert.equal(record.state, "failed");
    assert.match(record.error ?? "", /no checksum for/);
    assert.equal(fs.existsSync(path.join(tmpHome, "updates", "9.9.8", "LocalAide-9.9.8.AppImage")), false);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("server update stage reports no newer release instead of staging", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = releaseStub("0.2.5", "LocalAide-0.2.5.AppImage", Buffer.from("x"));
  try {
    const record = await updates.serverUpdateStage(() => {});
    assert.equal(record.state, "failed");
    assert.match(record.error ?? "", /No newer release/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ---- 6. provider updates with stubbed feeds ------------------------------------------

test("npm + llama feeds: versions read, failures yield null, never throw", async () => {
  const ok = async (url) => {
    if (String(url).includes("registry.npmjs.org")) {
      return new Response(JSON.stringify({ version: "2.1.332" }), { status: 200 });
    }
    return new Response(JSON.stringify({ tag_name: "b99999" }), { status: 200 });
  };
  assert.equal(await providerUpdates.npmLatest("@anthropic-ai/claude-code", ok), "2.1.332");
  assert.equal(await providerUpdates.llamaLatestTag(ok), "b99999");
  const failing = async () => { throw new Error("offline"); };
  assert.equal(await providerUpdates.npmLatest("@anthropic-ai/claude-code", failing), null);
  assert.equal(await providerUpdates.llamaLatestTag(failing), null);
  const notFound = async () => new Response("nope", { status: 404 });
  assert.equal(await providerUpdates.npmLatest("@anthropic-ai/claude-code", notFound), null);
});

test("provider updates: 11 drivers + engine, newest only when the feed says so", async () => {
  const stub = async (url) => {
    // encodeURIComponent turns "@anthropic-ai/claude-code" into
    // "%40anthropic-ai%2Fclaude-code", so match on the tail, not the raw name.
    if (String(url).includes("claude-code")) {
      return new Response(JSON.stringify({ version: "9.9.9" }), { status: 200 });
    }
    if (String(url).includes("codex")) {
      return new Response(JSON.stringify({ version: "0.1.0" }), { status: 200 });
    }
    if (String(url).includes("llama.cpp")) {
      return new Response(JSON.stringify({ tag_name: "b99999" }), { status: 200 });
    }
    return new Response("not found", { status: 404 });
  };
  const result = await providerUpdates.providerUpdates({ force: true, fetchImpl: stub });
  assert.equal(result.rows.length, 12);
  assert.ok(result.rows.some((r) => r.id === "llama-cpp" && r.kind === "engine"));
  const claude = result.rows.find((r) => r.id === "claude-code");
  assert.equal(claude.latest_version, "9.9.9");
  assert.equal(claude.source, "npm:@anthropic-ai/claude-code");
  // The feed says 9.9.9; only a driver with a readable installed version
  // older than that may claim an update — a missing driver never does.
  if (claude.available && claude.installed_version) assert.equal(claude.update_available, true);
  else assert.equal(claude.update_available, false);
  const codex = result.rows.find((r) => r.id === "codex");
  assert.equal(codex.latest_version, "0.1.0");
  const cursor = result.rows.find((r) => r.id === "cursor");
  assert.equal(cursor.latest_version, null);
  assert.equal(cursor.update_available, false);
});
