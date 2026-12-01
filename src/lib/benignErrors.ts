/**
 * Browser warnings that are not failures. "ResizeObserver loop completed with
 * undelivered notifications" (Chromium) and "ResizeObserver loop limit
 * exceeded" (older WebKit/Chromium) mean an observer callback changed layout
 * in the same frame; the frame is still drawn. They must never reach the user
 * as "Something went wrong".
 */
const BENIGN = /ResizeObserver loop (completed with undelivered notifications|limit exceeded)/i;

export function isBenignBrowserError(value: unknown): boolean {
  const text =
    typeof value === "string"
      ? value
      : value instanceof Error
        ? value.message
        : typeof (value as { message?: unknown } | null)?.message === "string"
          ? String((value as { message: string }).message)
          : "";
  return BENIGN.test(text);
}

/** Run `fn` at most once per animation frame, so an observer never changes layout inside its own callback. */
export function frameThrottle(fn: () => void): () => void {
  let queued = false;
  return () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      fn();
    });
  };
}
