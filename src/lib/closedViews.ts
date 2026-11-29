// Closed views: the stack Mod+Shift+T reopens.
//
// GOAT keeps a persisted stack of closed panel tabs and browser tabs
// (`closedViewStore.ts`) and reopens the most recent one. LocalAide's
// closable views are chat tabs and in-app browser tabs, so the stack holds
// those two kinds. Closing is never deleting: a chat tab's thread stays
// saved, and reopening just opens it again.
//
// The pure push/pop helpers are what the tests exercise; the module-level
// store is the localStorage-backed stack the shell and the tab stores share.

export type ClosedView =
  | { kind: "chat"; threadId: string; title: string; folder: string | null }
  | { kind: "browser"; url: string; title: string };

/** How many closed views survive a restart. */
export const MAX_CLOSED_VIEWS = 10;

const sameTarget = (a: ClosedView, b: ClosedView): boolean =>
  a.kind === b.kind &&
  (a.kind === "chat" && b.kind === "chat"
    ? a.threadId === b.threadId
    : a.kind === "browser" && b.kind === "browser"
      ? a.url === b.url
      : false);

/** Pushes a view on top of the stack. Re-closing the same view moves it to
    the top instead of duplicating it; the stack is capped. */
export function pushClosedView(stack: readonly ClosedView[], view: ClosedView): ClosedView[] {
  return [view, ...stack.filter((v) => !sameTarget(v, view))].slice(0, MAX_CLOSED_VIEWS);
}

/** Pops the most recently closed view, or null when the stack is empty. */
export function popClosedView(stack: readonly ClosedView[]): { stack: ClosedView[]; view: ClosedView } | null {
  if (stack.length === 0) return null;
  const [view, ...rest] = stack;
  return { stack: rest, view };
}

// ---- The persisted stack --------------------------------------------------

const CLOSED_VIEWS_KEY = "localaide-closed-views";

const isClosedView = (value: unknown): value is ClosedView => {
  if (!value || typeof value !== "object") return false;
  const view = value as ClosedView;
  if (view.kind === "chat") {
    return typeof view.threadId === "string" && typeof view.title === "string";
  }
  if (view.kind === "browser") {
    return typeof view.url === "string" && typeof view.title === "string";
  }
  return false;
};

function readStack(): ClosedView[] {
  try {
    const raw = localStorage.getItem(CLOSED_VIEWS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isClosedView).slice(0, MAX_CLOSED_VIEWS) : [];
  } catch {
    return [];
  }
}

function writeStack(stack: readonly ClosedView[]): void {
  try {
    localStorage.setItem(CLOSED_VIEWS_KEY, JSON.stringify(stack));
  } catch {
    // Storage full or unavailable: the stack is a nicety, not a promise.
  }
}

/** Remembers a view that was just closed. */
export function rememberClosedView(view: ClosedView): void {
  writeStack(pushClosedView(readStack(), view));
}

/** Takes the most recently closed view off the stack, or null. */
export function takeClosedView(): ClosedView | null {
  const popped = popClosedView(readStack());
  if (!popped) return null;
  writeStack(popped.stack);
  return popped.view;
}

/** Whether anything is waiting to be reopened. */
export function hasClosedViews(): boolean {
  return readStack().length > 0;
}
