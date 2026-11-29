// Headless stand-in for the `electron` module, used ONLY by the Node sidecar
// (electron/sidecar.mjs). The sidecar runs the same command table as the
// Electron backend, but there is no window, no native dialog and no OS shell
// in this process — so the desktop-only surface answers honestly instead of
// pretending to work.
//
// The stub is installed by electron-stub-loader.mjs, a Node module
// customization hook the sidecar registers before importing ./ipc.mjs. No
// other entry point ever loads it, so Electron builds are untouched.
//
// Slice 3 replaces the desktop-only commands (save/open dialogs, open_link,
// files_open/reveal, ui_scale) with Tauri-native implementations; until then
// they return NOT_IMPLEMENTED through the normal AppError shape, which the
// frontend already renders as one honest error.

import { AppError } from "./core/errors.mjs";

const unavailable = (name) => () => {
  throw new AppError("NOT_IMPLEMENTED", `${name} is not available in the headless sidecar.`);
};

/** Native file dialogs. The Tauri shell owns these in the migrated app. */
export const dialog = {
  showSaveDialog: unavailable("dialog.showSaveDialog"),
  showOpenDialog: unavailable("dialog.showOpenDialog"),
  showMessageBox: unavailable("dialog.showMessageBox"),
  showErrorBox: unavailable("dialog.showErrorBox"),
};

/** OS shell integration (open in browser / file manager / default app). */
export const shell = {
  openExternal: unavailable("shell.openExternal"),
  openPath: unavailable("shell.openPath"),
  showItemInFolder: unavailable("shell.showItemInFolder"),
  beep: () => {},
};

/** Windows: none exist in the sidecar, so lookups answer empty. */
export const BrowserWindow = {
  getFocusedWindow: () => null,
  getAllWindows: () => [],
  fromWebContents: () => null,
};

/** The sidecar captures the dispatch itself; it never registers IPC. */
export const ipcMain = {
  handle: () => {},
  handleOnce: () => {},
  removeHandler: () => {},
  on: () => {},
  once: () => {},
};

export default { dialog, shell, BrowserWindow, ipcMain };
