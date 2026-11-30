// Electron main process: one main window, one preload bridge, one command
// table. The renderer is the existing Svelte app, unchanged, talking through
// a Tauri-compatible shim so not one component had to be rewritten.
//
// Windows: a single main window (a second instance focuses it), plus
// pop-out windows for chat tabs. Streamed frames are routed to the window
// that owns the channel: every window's preload seeds its channel ids from
// a per-window base (`--localaide-channel-base`), so ids never collide
// across windows and a pop-out chat streams like a main-window one.

import { app, BrowserWindow, ipcMain, shell, dialog, nativeTheme, Menu, protocol, session, net, screen } from "electron";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { registerCommands } from "./ipc.mjs";
import { bus } from "./core/channels.mjs";
import { log } from "./core/log.mjs";
import { ensureAppDir } from "./core/config.mjs";
import { openDb, closeDb } from "./core/db.mjs";
import { loadWindowState, saveWindowState } from "./core/windowState.mjs";
import { createSplash } from "./core/splash.mjs";
import { shutdownEngine } from "./services/engine.mjs";
import { shutdownMcp } from "./services/mcp.mjs";
import { shutdownEmbeddingEngine } from "./services/embedding.mjs";
import { shutdownShare } from "./services/share.mjs";
import { shutdownRerankEngine } from "./services/rerank.mjs";
import { refreshSnapshotShortcut } from "./services/snapshots.mjs";
import { startHeadless, shutdownHeadless } from "./services/headless.mjs";
import { applyUiScale } from "./services/assist.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
// --dev (or LOCALAIDE_DEV_URL / NODE_ENV=development) loads the Vite dev
// server instead of dist/, for renderer work with the real backend.
const devUrl =
  process.env.LOCALAIDE_DEV_URL ||
  (process.env.NODE_ENV === "development" || process.argv.includes("--dev")
    ? "http://localhost:5173"
    : null);

// The custom scheme must be registered before the app is ready, so
// convertFileSrc can serve model images and HTML frames from disk.
protocol.registerSchemesAsPrivileged([
  { scheme: "localaide-file", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// The renderer never talks to the network directly (every provider call
// happens in this process over IPC), so the policy is tight: local scripts
// and styles, images from disk, data URLs and the web, loopback only for
// anything that connects.
const CSP = [
  "default-src 'self' localaide-file:",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: localaide-file: https:",
  "font-src 'self'",
  "connect-src 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

// One copy only: a second instance would share the database and start a
// second engine.
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
/** Every live window (main + pop-outs), for app-event broadcast. */
const windows = new Set();
/** Streaming channel id -> the window that created it. Channel ids are
    globally unique: each window's preload seeds its counter from a
    per-window base, so a pop-out can never steal the main window's frames. */
const channelOwners = new Map();
/** Next per-window channel base; the main window uses 0. */
let nextChannelBase = 0;

const sendTo = (contents, channel, payload) => {
  if (contents && !contents.isDestroyed()) contents.send(channel, payload);
};

// Frames go to the window that owns the channel (falling back to the main
// window when the owner is gone); app events go to every window. Registered
// once, at module load, so re-creating the main window never double-sends.
bus.on("frame", (frame) => {
  const owner = channelOwners.get(frame.channelId);
  if (owner && !owner.isDestroyed()) {
    sendTo(owner, "localaide:frame", frame);
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    sendTo(mainWindow.webContents, "localaide:frame", frame);
  }
});
bus.on("app-event", (event) => {
  for (const win of [...windows]) sendTo(win.webContents, "localaide:event", event);
});

// A guest page inside the in-app browser may only navigate the web; any
// other scheme (file:, app links, javascript:) is refused.
app.on("web-contents-created", (_event, contents) => {
  if (contents.getType() !== "webview") return;
  contents.on("will-navigate", (event, url) => {
    if (!/^https?:/.test(url)) event.preventDefault();
  });
});

/** The shared webPreferences for an app window: the preload bridge, no
    Node in the page, and `webviewTag` for the in-app browser surface. */
const baseWebPreferences = (channelBase) => ({
  preload: path.join(here, "preload.cjs"),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: false,
  spellcheck: true,
  webSecurity: true,
  webviewTag: true,
  additionalArguments: [`--localaide-channel-base=${channelBase}`],
});

/** Window events every app window gets: maximize state for the title bar,
    and the in-app browser's webview guard. */
const wireWindow = (win) => {
  windows.add(win);
  win.on("maximize", () => sendTo(win.webContents, "localaide:window", { maximized: true }));
  win.on("unmaximize", () => sendTo(win.webContents, "localaide:window", { maximized: false }));
  win.on("closed", () => windows.delete(win));
  // The browser surface's guests run sandboxed, with no Node, in the
  // browser partition, and may only load http(s).
  win.webContents.on("will-attach-webview", (event, webPreferences, params) => {
    if (!/^https?:/.test(params.src)) {
      event.preventDefault();
      return;
    }
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    webPreferences.sandbox = true;
    webPreferences.partition = "persist:localaide-browser";
  });
};

// Window frame options. On macOS the native title bar stays, so the traffic
// lights work and the renderer draws no second bar. Elsewhere the renderer
// draws the one title bar.
const chromeOptions = () =>
  process.platform === "darwin" ? {} : { frame: false, titleBarStyle: "hidden" };

const createWindow = (splash = null) => {
  const saved = loadWindowState(screen.getAllDisplays().map((d) => d.bounds));
  const bounds = saved?.bounds ?? { width: 1024, height: 720 };
  const options = {
    width: bounds.width,
    height: bounds.height,
    minWidth: 800,
    minHeight: 560,
    show: false,
    title: "LocalAide",
    backgroundColor: "#141414",
    // macOS keeps its native title bar (real traffic lights). Windows and
    // Linux draw their own chrome (TitleBar.svelte). The shipped Tauri shell does the same via
    // tauri.macos.conf.json.
    ...chromeOptions(),
    webPreferences: baseWebPreferences(0),
  };
  if (Number.isFinite(bounds.x)) options.x = bounds.x;
  if (Number.isFinite(bounds.y)) options.y = bounds.y;
  mainWindow = new BrowserWindow(options);
  wireWindow(mainWindow);

  mainWindow.once("ready-to-show", () => {
    if (splash && !splash.isDestroyed()) splash.close();
    mainWindow.show();
    if (saved?.maximized) mainWindow.maximize();
  });
  // A failed load still drops the splash, so the error page is visible
  // instead of a spinner that never ends.
  mainWindow.webContents.once("did-fail-load", () => {
    if (splash && !splash.isDestroyed()) splash.close();
  });

  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(here, "..", "dist", "index.html"));
  }

  // Links open in the user's browser, never inside the app window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });

  // Bounds persistence: save the normal (unmaximized) bounds on move and
  // resize, debounced; the maximized flag rides along so a maximized
  // window reopens maximized instead of reopening at full-screen size.
  let lastNormalBounds = saved?.bounds ?? null;
  let saveTimer = null;
  const saveBoundsSoon = () => {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
      lastNormalBounds = mainWindow.getBounds();
      saveWindowState({ bounds: lastNormalBounds, maximized: false });
    }, 400);
  };
  mainWindow.on("resize", saveBoundsSoon);
  mainWindow.on("move", saveBoundsSoon);
  mainWindow.on("maximize", () => saveWindowState({ bounds: lastNormalBounds ?? mainWindow.getBounds(), maximized: true }));
  mainWindow.on("unmaximize", () => {
    if (!mainWindow.isDestroyed()) saveWindowState({ bounds: mainWindow.getBounds(), maximized: false });
  });
  mainWindow.on("close", () => {
    if (mainWindow.isMaximized()) {
      saveWindowState({ bounds: lastNormalBounds ?? mainWindow.getBounds(), maximized: true });
    } else {
      saveWindowState({ bounds: mainWindow.getBounds(), maximized: false });
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
};

/** A chat tab in its own window: the same app, booted with
    `?popout=<threadId>`, showing that one chat and nothing else. */
const createPopoutWindow = (threadId) => {
  const channelBase = (nextChannelBase += 1_000_000);
  const pop = new BrowserWindow({
    width: 900,
    height: 640,
    minWidth: 640,
    minHeight: 420,
    show: false,
    title: "LocalAide",
    backgroundColor: "#141414",
    ...chromeOptions(),
    webPreferences: baseWebPreferences(channelBase),
  });
  wireWindow(pop);

  pop.once("ready-to-show", () => pop.show());

  if (devUrl) {
    const sep = devUrl.includes("?") ? "&" : "?";
    pop.loadURL(`${devUrl}${sep}popout=${encodeURIComponent(threadId)}`);
  } else {
    pop.loadFile(path.join(here, "..", "dist", "index.html"), { query: { popout: threadId } });
  }

  // Links in a pop-out open in the user's browser, like in the main window.
  pop.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
};

/** The native application menu. Its actions reach the renderer as
    `localaide:menu-action`, where the same `when` gate and dispatcher as
    the keyboard apply — so a menu accelerator never fires a shortcut its
    context forbids. The focused window gets the action (a pop-out included). */
const buildAppMenu = () => {
  const sendMenuAction = (action) => {
    const target = BrowserWindow.getFocusedWindow() ?? mainWindow;
    if (target && !target.isDestroyed()) sendTo(target.webContents, "localaide:menu-action", action);
  };
  const template = [
    ...(process.platform === "darwin"
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "New Chat", accelerator: "CmdOrCtrl+N", click: () => sendMenuAction("chat.new") },
        { label: "Reopen Closed Tab", accelerator: "CmdOrCtrl+Shift+T", click: () => sendMenuAction("view.reopenClosed") },
        { label: "Close Tab", accelerator: "CmdOrCtrl+W", click: () => sendMenuAction("tab.closeActive") },
        { type: "separator" },
        ...(process.platform === "darwin" ? [] : [{ role: "quit" }]),
      ],
    },
    {
      label: "View",
      submenu: [
        { label: "Toggle Sidebar", accelerator: "CmdOrCtrl+B", click: () => sendMenuAction("sidebar.toggle") },
        { label: "Activity View", accelerator: "CmdOrCtrl+Alt+U", click: () => sendMenuAction("sidebar.toggleActivity") },
        { type: "separator" },
        { label: "Back", accelerator: "CmdOrCtrl+[", click: () => sendMenuAction("navigation.back") },
        { label: "Forward", accelerator: "CmdOrCtrl+]", click: () => sendMenuAction("navigation.forward") },
        { type: "separator" },
        { label: "Command Palette", accelerator: "CmdOrCtrl+K", click: () => sendMenuAction("commandPalette.toggle") },
        { label: "Open In-App Browser", accelerator: "CmdOrCtrl+Alt+B", click: () => sendMenuAction("browser.open") },
        { type: "separator" },
        { label: "Zoom In", accelerator: "CmdOrCtrl+=", click: () => sendMenuAction("zoom.in") },
        { label: "Zoom Out", accelerator: "CmdOrCtrl+-", click: () => sendMenuAction("zoom.out") },
        { label: "Reset Zoom", accelerator: "CmdOrCtrl+0", click: () => sendMenuAction("zoom.reset") },
      ],
    },
    {
      label: "Window",
      submenu: [
        { label: "Minimize", accelerator: "CmdOrCtrl+M", click: () => sendMenuAction("window.minimize") },
        ...(process.platform === "darwin" ? [{ role: "zoom" }, { role: "front" }] : [{ label: "Close", accelerator: "CmdOrCtrl+Shift+W", role: "close" }]),
      ],
    },
    {
      label: "Help",
      submenu: [
        { label: "Keyboard Shortcuts", click: () => sendMenuAction("help.shortcuts") },
        { label: "LocalAide on GitHub", click: () => shell.openExternal("https://github.com/omarjson/LocalAide") },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
};

app.on("second-instance", () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(async () => {
  ensureAppDir();
  openDb();
  log("info", "LocalAide started", `electron ${process.versions.electron}`);
  registerCommands(ipcMain, (sender, channelId) => channelOwners.set(channelId, sender));

  // convertFileSrc targets: localaide-file://<encoded absolute path>.
  protocol.handle("localaide-file", (request) => {
    const raw = decodeURIComponent(new URL(request.url).pathname).replace(/^\/([A-Za-z]:)/, "$1");
    const file = path.resolve(raw);
    if (!fs.existsSync(file)) {
      return new Response("Not found", { status: 404 });
    }
    return net.fetch(pathToFileURL(file).toString());
  });

  // The CSP ships with every file:// response (dev server stays open for HMR).
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (details.url.startsWith("file://") || details.url.startsWith("localaide-file://")) {
      callback({ responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [CSP] } });
    } else {
      callback({ responseHeaders: details.responseHeaders });
    }
  });

  // The title bar's window controls and the About panel's version read.
  ipcMain.handle("localaide:window-control", (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (action === "minimize") win.minimize();
    else if (action === "toggle-maximize") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === "close") win.close();
  });
  ipcMain.handle("localaide:window-maximized", (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
  });
  ipcMain.handle("localaide:app-version", () => app.getVersion());
  ipcMain.handle("localaide:window-popout", (_event, threadId) => {
    if (typeof threadId !== "string" || !threadId.trim()) return;
    createPopoutWindow(threadId.trim());
  });

  // Headless server mode (slice 5): `localaide --headless` runs the backend
  // with no window — the share server is the API, scoped headless tokens
  // (Settings → Fleet) authorize it. No splash, no menu, no shortcuts.
  if (process.argv.includes("--headless")) {
    try {
      const started = await startHeadless({ tunnel: !process.argv.includes("--no-tunnel") });
      log("info", "headless ready", started.share?.url ?? "");
      // eslint-disable-next-line no-console
      console.log(`LocalAide headless: ${started.share?.url ?? "share did not start"}`);
      // eslint-disable-next-line no-console
      console.log("Stop with Ctrl+C. Use a headless token (Settings → Fleet) to call it.");
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error(`LocalAide headless failed: ${e?.message ?? e}`);
      app.quit();
      return;
    }
    process.on("SIGINT", () => { shutdownHeadless(); app.quit(); });
    process.on("SIGTERM", () => { shutdownHeadless(); app.quit(); });
    return;
  }

  buildAppMenu();
  nativeTheme.themeSource = "dark";
  // The snapshot shortcut (Settings → Snapshots) captures even when the
  // app is in the background; a shortcut the OS refuses just stays off.
  void refreshSnapshotShortcut().catch(() => undefined);
  // The splash covers the boot; the main window closes it when ready.
  const splash = createSplash();
  createWindow(splash);
  applyUiScale();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  shutdownEngine();
  shutdownMcp();
  shutdownEmbeddingEngine();
  shutdownShare();
  shutdownRerankEngine();
  closeDb();
});
