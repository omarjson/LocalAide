// Headless server mode: run the backend without a window (GOAT's
// `goat serve` / `goat start`). `localaide --headless` starts the share
// server (tunnel + LAN off by default — the tunnel is the public link) and
// keeps the process alive with no BrowserWindow. An owner lock stops a
// second headless copy from fighting over the same share server, and a
// machine nonce identifies this machine to remote clients, like GOAT's
// ServerEnvironmentMachine nonce.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { appDir } from "../core/paths.mjs";
import { log } from "../core/log.mjs";
import { startShare, stopShare, shareStatus } from "./share.mjs";

const LOCK_NAME = "headless.lock";
const NONCE_NAME = "machine-nonce";

const lockPath = () => path.join(appDir(), LOCK_NAME);
const noncePath = () => path.join(appDir(), NONCE_NAME);

let running = false;

/** The machine nonce: one stable random id per machine, created once. */
export function machineNonce() {
  try {
    const existing = fs.readFileSync(noncePath(), "utf8").trim();
    if (/^[0-9a-f]{32}$/.test(existing)) return existing;
  } catch { /* not created yet */ }
  const nonce = crypto.randomBytes(16).toString("hex");
  fs.mkdirSync(appDir(), { recursive: true });
  fs.writeFileSync(noncePath(), `${nonce}\n`, "utf8");
  return nonce;
}

/** True when another headless copy already holds the lock. */
export function headlessLocked() {
  try {
    const pid = Number(fs.readFileSync(lockPath(), "utf8").trim());
    if (!Number.isFinite(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false; // stale lock: the owner is gone
    }
  } catch {
    return false;
  }
}

function takeLock() {
  fs.mkdirSync(appDir(), { recursive: true });
  fs.writeFileSync(lockPath(), String(process.pid), "utf8");
}

function releaseLock() {
  try { fs.unlinkSync(lockPath()); } catch { /* already gone */ }
}

export function headlessStatus() {
  return {
    headless: running,
    locked: headlessLocked(),
    nonce: machineNonce(),
    share: shareStatus(),
  };
}

/** Start the backend with no window. Throws when another copy holds the lock. */
export async function startHeadless({ tunnel = true } = {}) {
  if (running) return headlessStatus();
  if (headlessLocked()) {
    throw new Error("Another headless LocalAide is already running on this machine.");
  }
  takeLock();
  const nonce = machineNonce();
  const started = await startShare({ tunnel, lan: false });
  running = true;
  log("info", "headless started", `${started.status.url ?? ""} (machine ${nonce.slice(0, 8)})`);
  return { ...headlessStatus(), started };
}

export function stopHeadless() {
  if (!running) return headlessStatus();
  stopShare();
  releaseLock();
  running = false;
  return headlessStatus();
}

/** Called on SIGINT/SIGTERM in headless mode. */
export function shutdownHeadless() {
  if (running) stopHeadless();
  else releaseLock();
}
