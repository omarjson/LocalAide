// Drag-resizable panels: the clamping and persistence the resize handle uses.
// Kept free of Svelte so Node's test runner can import it.

/** Keep a width inside [min, max]. A bad number falls back to min. */
export function clampWidth(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  const hi = Math.max(min, max);
  return Math.min(hi, Math.max(min, Math.round(value)));
}

/** The width after dragging by `delta` px. `edge` is the side of the panel the handle sits on. */
export function dragWidth(start: number, delta: number, edge: "right" | "left", min: number, max: number): number {
  return clampWidth(edge === "right" ? start + delta : start - delta, min, max);
}

/** The width after an arrow key, or null when the key does nothing. Home and End jump to the limits. */
export function keyWidth(key: string, current: number, edge: "right" | "left", min: number, max: number, step = 16): number | null {
  if (key === "Home") return min;
  if (key === "End") return max;
  if (key !== "ArrowLeft" && key !== "ArrowRight") return null;
  const grows = (key === "ArrowRight") === (edge === "right");
  return clampWidth(current + (grows ? step : -step), min, max);
}

type Store = Pick<Storage, "getItem" | "setItem">;

const defaultStore = (): Store | null => {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
};

/** A saved width, clamped; the fallback when nothing usable is saved. */
export function loadWidth(key: string, fallback: number, min: number, max: number, store: Store | null = defaultStore()): number {
  try {
    const raw = store?.getItem(key);
    if (raw == null) return clampWidth(fallback, min, max);
    const n = Number(raw);
    return Number.isFinite(n) ? clampWidth(n, min, max) : clampWidth(fallback, min, max);
  } catch {
    return clampWidth(fallback, min, max);
  }
}

/** Remember a width for the next launch. Storage can be unavailable; the width still applies now. */
export function saveWidth(key: string, width: number, store: Store | null = defaultStore()): void {
  try {
    store?.setItem(key, String(Math.round(width)));
  } catch {
    // ignore
  }
}
