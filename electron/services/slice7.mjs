// Slice 7: Library / search / voice / share / backups / updater.
// The pure, testable half: guest share links (GOAT GuestShareService —
// signed token, 24h TTL, quotas), provider-update rows (coding-agent
// drivers + the llama.cpp engine), and the server-update staging record.
// Each normalizer takes untrusted input and either returns a clean value
// or throws AppError.invalidInput; the IPC table merges the result into
// config.json, so a bad write can never corrupt the stored settings.
//
// Honest limits, on purpose:
// - Guest links need the share server running (the guest page is served by
//   it) and `beta.guest_links_enabled` on; flipping the switch off refuses
//   every guest link at once, including existing ones.
// - A guest reply runs the owner's model with read-only tools only
//   (web search, read a page, recall, ask the user). Files, skills, shell
//   and subagents are off, so no approval can ever fire from a guest turn.
// - Server updates stage (check → download → checksum → stage) but never
//   install: builds are unsigned and there is no signed release feed
//   (latest.json), so `serverUpdateInstall` always refuses with that
//   exact reason.
// - Provider updates only claim a newer version when a public release
//   endpoint says so (npm for Claude Code / Codex, GitHub for llama.cpp).
//   Every other driver reports "no public release feed" instead.

import crypto from "node:crypto";
import { AppError } from "../core/errors.mjs";

const bad = (message) => {
  throw AppError.invalidInput(message);
};

const isObj = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const cleanStr = (value, max) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
};
const intOf = (value, fallback, min, max) => {
  const n = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const newId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0")}`;

const sha256Hex = (text) => crypto.createHash("sha256").update(String(text ?? "")).digest("hex");

// ---- Guest share links -------------------------------------------------------
// GOAT: signed-token share, 24h TTL, quotas, guest read/reply view. The
// token is 48 hex chars (like the pairing tokens); only its SHA-256 is
// stored, the plain token is shown once at creation, inside the link.

export const GUEST_LINK_TTL_MS = 24 * 3600 * 1000;
export const GUEST_LINK_MAX_ACTIVE = 20;
export const GUEST_LINK_MAX_REPLIES = 50;
export const GUEST_REPLY_MAX_CHARS = 4000;

const validThreadId = (id) =>
  typeof id === "string" && id.length > 0 && id.length <= 64 && /^[A-Za-z0-9_-]+$/.test(id);

/** A new guest link: the plain token is returned once, never stored. */
export function newGuestLink(input, nowMs = Date.now()) {
  const threadId = isObj(input) ? input.thread_id : null;
  if (!validThreadId(threadId)) bad("Pick a conversation to share first.");
  const label = cleanStr(isObj(input) ? input.label : null, 80) ?? "Guest link";
  const plain = crypto.randomBytes(24).toString("hex");
  const createdAt = Math.floor(nowMs / 1000);
  return {
    link: {
      id: newId("guest"),
      thread_id: threadId,
      label,
      token_hash: sha256Hex(plain),
      created_at: createdAt,
      expires_at: createdAt + Math.floor(GUEST_LINK_TTL_MS / 1000),
      revoked: false,
      replies_used: 0,
      last_seen_at: null,
    },
    token: plain,
  };
}

/** The stored link, without anything that could stand in for the token. */
export function guestLinkPublic(link) {
  if (!isObj(link)) return null;
  const { token_hash: _hash, ...rest } = link;
  return rest;
}

/** True when the link may still be used (not revoked, not expired). */
export function guestLinkLive(link, nowSecs = Math.floor(Date.now() / 1000)) {
  if (!isObj(link)) return false;
  if (link.revoked === true) return false;
  return Number.isFinite(link.expires_at) && link.expires_at > nowSecs;
}

/** The live link a presented token belongs to, or null. */
export function findGuestLink(links, token, nowSecs = Math.floor(Date.now() / 1000)) {
  const t = String(token ?? "").trim();
  if (t.length !== 48 || !/^[0-9a-fA-F]+$/.test(t)) return null;
  const hash = sha256Hex(t);
  const list = Array.isArray(links) ? links : [];
  const found = list.find((l) => l?.token_hash === hash);
  return found && guestLinkLive(found, nowSecs) ? found : null;
}

/** The guest URL: the share server's base plus the token in the query. */
export function guestLinkUrl(base, token) {
  const b = String(base ?? "").replace(/\/+$/, "");
  if (!b) return null;
  return `${b}/guest?g=${token}`;
}

/** A guest reply, validated before it is stored or answered. */
export function cleanGuestReply(body) {
  const text = typeof body?.message === "string" ? body.message.trim() : "";
  if (!text) bad("Write a message first.");
  if ([...text].length > GUEST_REPLY_MAX_CHARS) {
    bad(`Guest messages are at most ${GUEST_REPLY_MAX_CHARS} characters.`);
  }
  return text;
}

/** True when the link may take another reply (quota, GOAT-style). */
export function guestLinkCanReply(link) {
  return guestLinkLive(link) && (link.replies_used ?? 0) < GUEST_LINK_MAX_REPLIES;
}

// ---- Versions ------------------------------------------------------------------

/** The first `x.y.z` in a version line (`claude --version` output, …). */
export function parseSemver(text) {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(String(text ?? ""));
  return match ? `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}` : null;
}

/** -1 when a < b, 0 when equal, 1 when a > b (dotted numerics). */
export function compareSemver(a, b) {
  const parse = (v) => String(v ?? "").split(".").map((p) => Number(p.trim()) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) {
    if ((y[i] ?? 0) > (x[i] ?? 0)) return -1;
    if ((y[i] ?? 0) < (x[i] ?? 0)) return 1;
  }
  return 0;
}

/** llama.cpp build tags are `b<number>`; compare the number. */
export function compareLlamaBuild(a, b) {
  const num = (v) => {
    const m = /^b(\d+)$/.exec(String(v ?? "").trim());
    return m ? Number(m[1]) : null;
  };
  const [x, y] = [num(a), num(b)];
  if (x === null || y === null) return null;
  return x < y ? -1 : x > y ? 1 : 0;
}

/** `SHA256SUMS` text → Map of file name → hex hash. */
export function parseSha256Sums(text) {
  const out = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line.trim());
    if (match) out.set(match[2].trim(), match[1].toLowerCase());
  }
  return out;
}

// ---- Server-update staging -----------------------------------------------------
// Stages: checking → downloading → verifying → staged (or failed). The
// record lives in `~/.aiassistant/update-stage.json` so the UI can show it
// across restarts. Install is not a stage: it always refuses (see
// SERVER_UPDATE_BLOCKED).

export const SERVER_UPDATE_BLOCKED =
  "LocalAide builds are unsigned and there is no signed release feed (latest.json), so this copy cannot download-and-install a server update by itself. Download the new version from the release page.";

export const SERVER_UPDATE_STAGES = ["idle", "checking", "downloading", "verifying", "staged", "failed"];

/** A stored staging record, cleaned; null when it is not a record at all. */
export function validateStageRecord(input) {
  if (!isObj(input)) return null;
  const state = SERVER_UPDATE_STAGES.includes(input.state) ? input.state : null;
  if (!state) return null;
  return {
    state,
    version: typeof input.version === "string" ? input.version : null,
    tag: typeof input.tag === "string" ? input.tag : null,
    asset_name: typeof input.asset_name === "string" ? input.asset_name : null,
    asset_size: intOf(input.asset_size, null, 0, Number.MAX_SAFE_INTEGER),
    downloaded_bytes: intOf(input.downloaded_bytes, 0, 0, Number.MAX_SAFE_INTEGER),
    error: typeof input.error === "string" ? input.error : null,
    updated_at: intOf(input.updated_at, 0, 0, Number.MAX_SAFE_INTEGER),
  };
}

/** The release asset that installs on this computer, if the release has one. */
export function pickReleaseAsset(assets, platform = process.platform, arch = process.arch) {
  const list = Array.isArray(assets) ? assets.filter((a) => typeof a?.name === "string") : [];
  const sums = list.find((a) => /^SHA256SUMS(\.txt)?$/i.test(a.name)) ?? null;
  let asset = null;
  let reason = null;
  const byName = (test) => list.find((a) => test(a.name)) ?? null;
  if (platform === "darwin") {
    asset = arch === "arm64"
      ? byName((n) => /arm64/i.test(n) && /\.dmg$/i.test(n))
      : byName((n) => !/arm64/i.test(n) && /\.dmg$/i.test(n));
    if (!asset) reason = "This release has no macOS disk image for this computer.";
  } else if (platform === "win32") {
    asset = arch === "arm64"
      ? byName((n) => /arm64/i.test(n) && /\.exe$/i.test(n))
      : byName((n) => !/arm64/i.test(n) && /\.exe$/i.test(n));
    if (!asset) reason = "This release has no Windows installer for this computer.";
  } else {
    asset = arch === "arm64"
      ? byName((n) => /arm64/i.test(n) && /\.AppImage$/i.test(n))
      : byName((n) => !/arm64/i.test(n) && /\.AppImage$/i.test(n));
    if (!asset) reason = "This release has no Linux AppImage for this computer.";
  }
  return { asset, checksum: sums, reason };
}

// ---- Provider updates ------------------------------------------------------------
// A row per provider surface: the 11 coding-agent drivers (slice 5) plus
// the local llama.cpp engine. A newer version is only ever claimed when a
// public release endpoint reports one.

export const NPM_PACKAGE_FOR_DRIVER = {
  "claude-code": "@anthropic-ai/claude-code",
  "claude-cloud": "@anthropic-ai/claude-code",
  codex: "@openai/codex",
};

export const NO_FEED_NOTE = {
  cursor: "Cursor ships its own agent; there is no public release feed to check.",
  pi: "The `pi` CLI has no public release feed to check (the `pi` package on npm is a different program).",
  grok: "The Grok ACP agent has no public release feed to check.",
  muse: "Muse has no public release feed to check.",
  fx: "The `fx` CLI has no public release feed to check.",
  "devin-cloud": "Devin Cloud has no public release feed to check.",
  antigravity: "Antigravity has no standalone release feed to check.",
  "acp-registry": "Custom ACP agents have no release feed — each one updates its own way.",
};

/** One driver row, from its live probe + the newest version the feed reports. */
export function driverUpdateRow(driver, latestVersion) {
  const pkg = NPM_PACKAGE_FOR_DRIVER[driver.id] ?? null;
  const installed = parseSemver(driver.version);
  const source = pkg ? `npm:${pkg}` : null;
  let note;
  if (!driver.available) {
    note = driver.reason ?? "Not installed on this computer.";
  } else if (driver.id === "claude-cloud") {
    note = "Shares the `claude` CLI with Claude Code — same version, same update.";
  } else if (!pkg) {
    note = NO_FEED_NOTE[driver.id] ?? "No public release feed to check.";
  } else if (!installed) {
    note = "Installed, but its version number could not be read — run the check again after using it once.";
  } else if (latestVersion && compareSemver(installed, latestVersion) < 0) {
    note = `Version ${latestVersion} is out. Update the CLI the way it was installed (for example \`npm install -g ${pkg}\`).`;
  } else if (latestVersion) {
    note = "Newest version known.";
  } else {
    note = "The release feed did not answer — the installed version is shown, nothing claimed.";
  }
  return {
    id: driver.id,
    label: driver.label,
    kind: "driver",
    binary: driver.binary,
    installed_version: installed,
    installed_raw: driver.version ?? null,
    latest_version: latestVersion ?? null,
    update_available: Boolean(installed && latestVersion && compareSemver(installed, latestVersion) < 0),
    source,
    note,
  };
}

/** The local engine row: the build LocalAide pins, against upstream. */
export function engineUpdateRow(installedBuild, latestTag) {
  const cmp = latestTag ? compareLlamaBuild(installedBuild, latestTag) : null;
  let note;
  if (latestTag === null) {
    note = "The llama.cpp release feed did not answer — the pinned build is shown, nothing claimed.";
  } else if (cmp === null) {
    // Upstream moved from `b<number>` tags to `vX.Y.Z` (v1.1.0, Nov 2026):
    // the feed answered, but the two schemes cannot be compared, so no
    // update is claimed either way.
    note = `Upstream's newest release is tagged ${latestTag}, which uses a different scheme than the pinned build ${installedBuild}, so the two cannot be compared directly. Engine builds are pinned per LocalAide release — a newer build arrives with the next LocalAide update, not as a separate install.`;
  } else if (cmp < 0) {
    note = `Upstream released ${latestTag}. Engine builds are pinned per LocalAide release, so a newer build arrives with the next LocalAide update — it is not installed separately.`;
  } else {
    note = "Pinned build is the newest upstream release.";
  }
  return {
    id: "llama-cpp",
    label: "Local engine (llama.cpp)",
    kind: "engine",
    binary: null,
    installed_version: installedBuild,
    installed_raw: installedBuild,
    latest_version: latestTag ?? null,
    update_available: cmp !== null && cmp < 0,
    source: "github:ggml-org/llama.cpp",
    note,
  };
}
