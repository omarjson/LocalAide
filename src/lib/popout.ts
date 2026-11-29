// Pop-out windows: a chat tab opened in its own BrowserWindow.
//
// The pop-out window loads the same app with `?popout=<threadId>`. The app
// boots in pop-out mode when that query is present: no sidebar, no tab
// restore, just that one chat. The main process creates the window
// (`localaide:window-popout`); this module is the renderer's side of it.
//
// Under Tauri the shell sets `window.__LOCALAIDE_POPOUT__` from an
// initialization script instead (a query string on the app URL is not
// reliable there); the URL parameter stays the Electron path and the
// fallback.

/** The thread id a pop-out window was opened for, or null in the main window. */
export function popoutThreadId(): string | null {
  try {
    const fromShell = (globalThis as unknown as { __LOCALAIDE_POPOUT__?: unknown }).__LOCALAIDE_POPOUT__;
    if (typeof fromShell === "string" && fromShell) return fromShell;
    const id = new URLSearchParams(window.location.search).get("popout");
    return id ? id : null;
  } catch {
    return null;
  }
}

/** True when this renderer is a pop-out window rather than the main one. */
export function isPopout(): boolean {
  return popoutThreadId() !== null;
}
