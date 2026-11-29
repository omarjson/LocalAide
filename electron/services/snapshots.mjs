// Snapshots: screen/window capture through Electron's desktopCapturer,
// plus the global shortcut that captures without opening the app first.
// The capture is a thumbnail-sized image, not a recording; the renderer
// decides what to do with it (attach it to the current chat draft).

import { AppError } from "../core/errors.mjs";
import { emitEvent } from "../core/channels.mjs";
import { loadConfig } from "../core/config.mjs";
import { log } from "../core/log.mjs";

let electronMod = null;
/** Dynamic import: plain Node can load this module (for tests) without Electron. */
async function electron() {
  if (!electronMod) electronMod = await import("electron");
  return electronMod;
}

function pickSource(sources, sourceId) {
  if (sourceId) {
    const found = sources.find((s) => s.id === sourceId);
    if (found) return found;
  }
  return sources.find((s) => s.id.startsWith("screen:")) ?? sources[0] ?? null;
}

/** Small thumbnails for the source picker. */
export async function listSnapshotSources() {
  const { desktopCapturer } = await electron();
  const sources = await desktopCapturer.getSources({
    types: ["window", "screen"],
    thumbnailSize: { width: 320, height: 180 },
  });
  return sources.map((s) => ({ id: s.id, name: s.name || s.id, thumbnail: s.thumbnail.toDataURL() }));
}

/** Capture one screen (or a chosen window) as a PNG data URL. */
export async function captureSnapshot(sourceId = null) {
  const { desktopCapturer } = await electron();
  const sources = await desktopCapturer.getSources({
    types: ["screen", "window"],
    thumbnailSize: { width: 1920, height: 1080 },
  });
  const source = pickSource(sources, typeof sourceId === "string" ? sourceId : null);
  if (!source) throw AppError.invalidInput("No screen or window is available to capture.");
  const image = source.thumbnail;
  if (image.isEmpty()) throw AppError.invalidInput(`“${source.name}” gave back an empty capture.`);
  const size = image.getSize();
  return {
    source_id: source.id,
    source_name: source.name || source.id,
    data_url: image.toDataURL(),
    width: size.width,
    height: size.height,
  };
}

let registeredShortcut = null;

/** (Re)register the global capture shortcut from config. Called at
 *  startup and whenever the snapshot settings change. A shortcut the OS
 *  refuses (already taken, invalid) logs a warning and stays off rather
 *  than breaking startup. */
export async function refreshSnapshotShortcut() {
  const { globalShortcut } = await electron();
  if (registeredShortcut) {
    try {
      globalShortcut.unregister(registeredShortcut);
    } catch {
      /* already gone */
    }
    registeredShortcut = null;
  }
  const settings = loadConfig().snapshots ?? {};
  if (settings.enabled === false || !settings.shortcut) return;
  let ok = false;
  try {
    ok = globalShortcut.register(settings.shortcut, () => void captureAndEmit());
  } catch (e) {
    log("warn", "Snapshot shortcut did not register", `${settings.shortcut}: ${String(e?.message ?? e)}`);
    return;
  }
  if (ok) registeredShortcut = settings.shortcut;
  else log("warn", "Snapshot shortcut did not register", settings.shortcut);
}

async function captureAndEmit() {
  try {
    const shot = await captureSnapshot();
    emitEvent("localaide:snapshot-captured", {
      data_url: shot.data_url,
      source_name: shot.source_name,
      at: Date.now(),
    });
  } catch (e) {
    log("warn", "Snapshot capture failed", String(e?.message ?? e));
  }
}
