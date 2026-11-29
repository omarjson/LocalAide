// Window bounds persistence: save the main window's bounds on move/resize,
// restore them on launch, validated against the connected displays.
//
// The validation is GOAT's `DesktopWindowBounds.ts` (`fitsWithinDisplays`):
// the saved rect, inset by 1px (a window snapped to a display edge can be
// reported 1px past it), must be fully covered by the union of the displays,
// so a window saved on a monitor that is no longer plugged in never opens
// off-screen. Bounds that fail validation fall back to the default size.

import fs from "node:fs";
import path from "node:path";
import { appDir } from "./paths.mjs";

export const windowStatePath = () => path.join(appDir(), "window-state.json");

/** Smallest window the app will restore; anything smaller is corrupt state. */
export const MIN_RESTORED_WIDTH = 400;
export const MIN_RESTORED_HEIGHT = 300;

// A window snapped to a display edge can be reported 1px past that edge.
const SAVED_BOUNDS_EDGE_TOLERANCE_PX = 1;

const toEdges = (bounds) => ({
  left: bounds.x,
  top: bounds.y,
  right: bounds.x + bounds.width,
  bottom: bounds.y + bounds.height,
});

const insetEdges = (rect, by) => ({
  left: rect.left + by,
  top: rect.top + by,
  right: rect.right - by,
  bottom: rect.bottom - by,
});

const subtractRect = (rect, cover) => {
  const overlapLeft = Math.max(rect.left, cover.left);
  const overlapTop = Math.max(rect.top, cover.top);
  const overlapRight = Math.min(rect.right, cover.right);
  const overlapBottom = Math.min(rect.bottom, cover.bottom);
  if (overlapLeft >= overlapRight || overlapTop >= overlapBottom) return [rect];
  const remainder = [];
  if (rect.left < overlapLeft) {
    remainder.push({ left: rect.left, top: rect.top, right: overlapLeft, bottom: rect.bottom });
  }
  if (overlapRight < rect.right) {
    remainder.push({ left: overlapRight, top: rect.top, right: rect.right, bottom: rect.bottom });
  }
  if (rect.top < overlapTop) {
    remainder.push({ left: overlapLeft, top: rect.top, right: overlapRight, bottom: overlapTop });
  }
  if (overlapBottom < rect.bottom) {
    remainder.push({ left: overlapLeft, top: overlapBottom, right: overlapRight, bottom: rect.bottom });
  }
  return remainder;
};

/**
 * True when the window rect is fully covered by the given displays
 * (each `{x, y, width, height}`).
 */
export function fitsWithinDisplays(windowBounds, displays) {
  if (!windowBounds || windowBounds.width <= 0 || windowBounds.height <= 0 || !displays || displays.length === 0) {
    return false;
  }
  let uncovered = [insetEdges(toEdges(windowBounds), SAVED_BOUNDS_EDGE_TOLERANCE_PX)];
  for (const display of displays) {
    if (!display || display.width <= 0 || display.height <= 0) continue;
    uncovered = uncovered.flatMap((rect) => subtractRect(rect, toEdges(display)));
    if (uncovered.length === 0) return true;
  }
  return uncovered.length === 0;
}

const isValidBounds = (bounds) =>
  bounds &&
  Number.isFinite(bounds.x) &&
  Number.isFinite(bounds.y) &&
  Number.isFinite(bounds.width) &&
  Number.isFinite(bounds.height) &&
  bounds.width >= MIN_RESTORED_WIDTH &&
  bounds.height >= MIN_RESTORED_HEIGHT;

/**
 * Reads the saved window state, or null when there is none, it is corrupt,
 * or the saved bounds no longer fit any connected display. `displays` is
 * the list of `screen.getAllDisplays()` bounds.
 */
export function loadWindowState(displays) {
  try {
    const raw = fs.readFileSync(windowStatePath(), "utf-8");
    const parsed = JSON.parse(raw);
    const bounds = parsed?.bounds;
    if (!isValidBounds(bounds)) return null;
    if (!fitsWithinDisplays(bounds, displays)) return null;
    return { bounds: { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }, maximized: parsed?.maximized === true };
  } catch {
    return null;
  }
}

/** Writes the window state. Failures are silent: bounds are a nicety. */
export function saveWindowState(state) {
  try {
    if (!state || !isValidBounds(state.bounds)) return;
    fs.mkdirSync(appDir(), { recursive: true });
    fs.writeFileSync(windowStatePath(), JSON.stringify({ bounds: state.bounds, maximized: state.maximized === true }));
  } catch {
    // A window that cannot save its bounds still opens fine.
  }
}
