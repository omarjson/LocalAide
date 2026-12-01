// Update check (ADR-0005). Nothing runs on its own: the user presses
// "Check for updates". This build has no signed updater, so the result
// links to the release page; can_install stays false, like the Rust build
// without an update key.
//
// Slice 7 adds the server self-update staging flow (GOAT
// `ServerUpdateAction.tsx` / `updateOutdatedServer`: downloading →
// installing → resuming). LocalAide stages honestly: check → download the
// release asset for this computer → verify its SHA-256 against the
// release's own SHA256SUMS → stage it under ~/.aiassistant/updates. The
// last step never runs: builds are unsigned and there is no signed
// release feed (latest.json), so `serverUpdateInstall` always refuses
// with that exact reason. A staged file proves the download, not an
// install.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { AppError } from "../core/errors.mjs";
import { appDir } from "../core/paths.mjs";
import { SERVER_UPDATE_BLOCKED, parseSha256Sums, pickReleaseAsset, validateStageRecord } from "./slice7.mjs";

const require = createRequire(import.meta.url);

const RELEASES_API = "https://api.github.com/repos/omarjson/LocalAide/releases/latest";
const RELEASES_PAGE = "https://github.com/omarjson/LocalAide/releases/latest";
const MAX_NOTES_CHARS = 4000;

/**
 * The app version, read once. The packaged app ships only the electron/ tree,
 * so ../../package.json does not exist there (that made the version "0.0.0"
 * and every published release look newer). electron/version.json travels
 * with the backend; bump-version.mjs keeps it in step with package.json.
 */
let cachedVersion = null;
export function appVersion() {
  if (cachedVersion) return cachedVersion;
  for (const file of ["../version.json", "../../package.json"]) {
    try {
      const v = require(file)?.version;
      if (typeof v === "string" && v) {
        cachedVersion = v;
        return v;
      }
    } catch {
      // try the next source
    }
  }
  cachedVersion = "0.0.0";
  return cachedVersion;
}

const trimNotes = (notes) => {
  const trimmed = String(notes ?? "").trim();
  if (!trimmed) return null;
  return [...trimmed].length <= MAX_NOTES_CHARS ? trimmed : `${[...trimmed].slice(0, MAX_NOTES_CHARS).join("")}…`;
};

/** True when latest is strictly newer than current (dotted numerics). */
export function versionNewer(current, latest) {
  const parse = (v) => v.split(".").map((p) => Number(p.trim()) || 0);
  const [a, b] = [parse(current), parse(latest)];
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (y > x) return true;
    if (y < x) return false;
  }
  return false;
}

/**
 * The newest published release's version and notes. Offline or any HTTP
 * failure yields (null, null), and the UI shows "already newest".
 */
export async function latestRelease() {
  const full = await latestReleaseFull();
  return [full.tag, full.notes];
}

/** The newest published release, with its assets for staging. */
export async function latestReleaseFull() {
  try {
    const response = await fetch(RELEASES_API, {
      headers: {
        "User-Agent": "LocalAide-update-check",
        Accept: "application/vnd.github+json",
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return { tag: null, notes: null, assets: [] };
    const body = await response.json();
    const tag = typeof body?.tag_name === "string" ? body.tag_name.replace(/^v/, "") : null;
    const assets = Array.isArray(body?.assets)
      ? body.assets
          .filter((a) => typeof a?.name === "string" && typeof a?.browser_download_url === "string")
          .map((a) => ({ name: a.name, size: Number(a.size) || null, url: a.browser_download_url }))
      : [];
    return { tag, notes: trimNotes(body?.body), assets };
  } catch {
    return { tag: null, notes: null, assets: [] };
  }
}

export async function updateCheck() {
  const current = appVersion();
  const [latest, notes] = await latestRelease();
  const available = latest ? versionNewer(current, latest) : false;
  return {
    current_version: current,
    latest_version: available ? latest : current,
    update_available: available,
    release_url: RELEASES_PAGE,
    can_install: false,
    notes: available ? notes : null,
  };
}

/** In-app install: not available in this build. */
export function updateInstall() {
  throw new AppError(
    "UPDATE_UNAVAILABLE",
    "This copy of LocalAide cannot install updates by itself. Download the new version from the release page.",
  );
}

// ---- Server self-update staging (slice 7) ------------------------------------
// The staging record + staged file live under ~/.aiassistant/updates/.
// The record is the UI's source of truth; a restart never loses the stage.

const stageDir = () => path.join(appDir(), "updates");
const stageRecordPath = () => path.join(stageDir(), "update-stage.json");
const stageFilePath = (tag, assetName) => path.join(stageDir(), tag, assetName);

function readStageRecord() {
  try {
    return validateStageRecord(JSON.parse(fs.readFileSync(stageRecordPath(), "utf8")));
  } catch {
    return null;
  }
}

function writeStageRecord(record) {
  fs.mkdirSync(stageDir(), { recursive: true });
  const clean = validateStageRecord({ ...record, updated_at: Math.floor(Date.now() / 1000) });
  fs.writeFileSync(stageRecordPath(), `${JSON.stringify(clean, null, 2)}\n`);
  return clean;
}

function failStage(record, error) {
  return writeStageRecord({ ...record, state: "failed", error: String(error ?? "Staging failed.") });
}

/** The current staging state, for Settings → About → Updates. */
export function serverUpdateStatus() {
  const record = readStageRecord();
  return {
    current_version: appVersion(),
    stage: record?.state ?? "idle",
    record,
    install_blocked: SERVER_UPDATE_BLOCKED,
  };
}

/** Check for a newer release and name the asset this computer would stage. */
export async function serverUpdateCheck() {
  const current = appVersion();
  const full = await latestReleaseFull();
  const available = full.tag ? versionNewer(current, full.tag) : false;
  let candidate = null;
  if (available && full.tag) {
    const picked = pickReleaseAsset(full.assets);
    candidate = {
      version: full.tag,
      tag: full.tag,
      asset_name: picked.asset?.name ?? null,
      asset_size: picked.asset?.size ?? null,
      has_checksum: Boolean(picked.checksum),
      asset_reason: picked.asset ? null : picked.reason,
    };
  }
  return {
    current_version: current,
    latest_version: available ? full.tag : current,
    update_available: available,
    candidate,
    release_url: RELEASES_PAGE,
    install_blocked: SERVER_UPDATE_BLOCKED,
  };
}

async function downloadToFile(url, dest, onProgress, fetchImpl) {
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "LocalAide-server-update-stage", Accept: "application/octet-stream" },
    signal: AbortSignal.timeout(600_000),
  });
  if (!response.ok || !response.body) {
    throw new Error(`The download failed (HTTP ${response.status ?? "?"}) — nothing was staged.`);
  }
  const total = Number(response.headers?.get?.("content-length") ?? NaN);
  const reader = response.body.getReader();
  const file = fs.createWriteStream(dest);
  let downloaded = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      downloaded += value.byteLength;
      await new Promise((resolve, reject) => {
        file.write(Buffer.from(value), (e) => (e ? reject(e) : resolve()));
      });
      onProgress?.({ stage: "downloading", downloaded, total: Number.isFinite(total) ? total : null });
    }
  } finally {
    await new Promise((resolve) => file.end(resolve));
  }
  return downloaded;
}

const sha256File = (file) =>
  new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });

/**
 * Stage a newer release: check → download the asset for this computer →
 * verify its SHA-256 against the release's SHA256SUMS → record "staged".
 * Throws (and records "failed") when there is no newer release, no asset
 * for this computer, or no checksum to verify against — an unverified
 * download is never staged. `fetchImpl` is injectable for tests.
 */
export async function serverUpdateStage(onProgress, { fetchImpl = fetch } = {}) {
  const current = appVersion();
  let record = writeStageRecord({ state: "checking", version: null, tag: null, asset_name: null, asset_size: null, downloaded_bytes: 0, error: null });
  const full = await latestReleaseFull();
  if (!full.tag || !versionNewer(current, full.tag)) {
    return failStage(record, `No newer release to stage — this copy is ${current}.`);
  }
  const picked = pickReleaseAsset(full.assets);
  if (!picked.asset) {
    return failStage(record, picked.reason ?? "This release has no installer for this computer.");
  }
  record = writeStageRecord({
    ...record,
    state: "downloading",
    version: full.tag,
    tag: full.tag,
    asset_name: picked.asset.name,
    asset_size: picked.asset.size,
    downloaded_bytes: 0,
  });
  const dest = stageFilePath(full.tag, picked.asset.name);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    await downloadToFile(picked.asset.url, dest, (event) => {
      writeStageRecord({ ...record, downloaded_bytes: event.downloaded });
      onProgress?.(event);
    }, fetchImpl);
  } catch (e) {
    try { fs.unlinkSync(dest); } catch { /* already gone */ }
    return failStage(record, e?.message ?? "The download failed — nothing was staged.");
  }
  record = writeStageRecord({ ...record, state: "verifying", downloaded_bytes: picked.asset.size ?? record.downloaded_bytes });
  onProgress?.({ stage: "verifying", downloaded: record.downloaded_bytes, total: picked.asset.size ?? null });
  if (!picked.checksum) {
    try { fs.unlinkSync(dest); } catch { /* already gone */ }
    return failStage(record, "This release publishes no SHA256SUMS file, so the download cannot be verified — nothing was staged.");
  }
  let sums;
  try {
    const response = await fetchImpl(picked.checksum.url, { signal: AbortSignal.timeout(60_000) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    sums = parseSha256Sums(await response.text());
  } catch {
    try { fs.unlinkSync(dest); } catch { /* already gone */ }
    return failStage(record, "The release's SHA256SUMS file could not be read, so the download cannot be verified — nothing was staged.");
  }
  const expected = sums.get(picked.asset.name);
  if (!expected) {
    try { fs.unlinkSync(dest); } catch { /* already gone */ }
    return failStage(record, `The release's SHA256SUMS file lists no checksum for ${picked.asset.name} — nothing was staged.`);
  }
  const actual = await sha256File(dest);
  if (actual !== expected) {
    try { fs.unlinkSync(dest); } catch { /* already gone */ }
    return failStage(record, "The download's checksum does not match the release — the file was deleted, nothing was staged.");
  }
  return writeStageRecord({ ...record, state: "staged", error: null });
}

/**
 * Install a staged server update: the honest placeholder. The staging
 * machinery above is real, but this step cannot run — builds are unsigned
 * and there is no signed release feed — so it always refuses with the
 * exact reason, and never pretends an update installed.
 */
export function serverUpdateInstall() {
  throw new AppError("SERVER_UPDATE_UNAVAILABLE", SERVER_UPDATE_BLOCKED);
}
