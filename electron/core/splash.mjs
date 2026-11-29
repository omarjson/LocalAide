// The connecting splash: a small frameless window shown while the app
// boots, closed the moment the main window is ready to show.
//
// GOAT's `showConnectingSplash` is 360x220, frameless, non-resizable, with a
// data-URL splash until the backend is ready. Same shape here: the splash
// carries no scripts and no backend calls, just the name and a spinner, so
// it can show before anything else has loaded.

import { BrowserWindow } from "electron";

const SPLASH_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { margin: 0; padding: 0; box-sizing: border-box; }
  body { width: 360px; height: 220px; background: #141414; color: #f5f5f4;
    font-family: -apple-system, "Segoe UI", sans-serif;
    display: flex; flex-direction: column; align-items: center; justify-content: center;
    gap: 14px; -webkit-app-region: drag; user-select: none; }
  .mark { width: 40px; height: 40px; border-radius: 12px; background: #f97316;
    display: flex; align-items: center; justify-content: center;
    font-size: 22px; font-weight: 800; color: #141414; }
  .name { font-size: 15px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
  .spin { width: 18px; height: 18px; border-radius: 50%;
    border: 2px solid #3f3f46; border-top-color: #f97316;
    animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  .sub { font-size: 12px; color: #a1a1aa; }
</style></head><body>
  <div class="mark">L</div>
  <div class="name">LocalAide</div>
  <div class="spin"></div>
  <div class="sub">Starting&hellip;</div>
</body></html>`;

/** Creates the splash window and shows it as soon as it is ready. */
export function createSplash() {
  const splash = new BrowserWindow({
    width: 360,
    height: 220,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    frame: false,
    center: true,
    show: false,
    skipTaskbar: true,
    backgroundColor: "#141414",
    title: "LocalAide",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  splash.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(SPLASH_HTML)}`);
  splash.once("ready-to-show", () => {
    if (!splash.isDestroyed()) splash.show();
  });
  return splash;
}
