// Coding-agent provider drivers: detection + probing only. No driver can
// run a session yet — each one needs its CLI (and account) installed first,
// and `driversStatus()` reports exactly that. Detection uses the system
// PATH (`which`/`where`); version probes run `<cli> --version` with an 8s
// timeout; ACP drivers get a JSON-RPC `initialize` handshake over stdio.
// Nothing here fakes a working provider: a driver with no binary reports
// `available: false` with the exact missing requirement.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../core/config.mjs";
import {
  DRIVERS,
  acpInitializeFrame,
  driverById,
  driverStatusShape,
} from "./slice5.mjs";

const PROBE_TIMEOUT_MS = 8_000;
const CACHE_MS = 60_000;

let cached = null;
let cachedAt = 0;

/** The full path of a binary on PATH, or null. */
export function whichBinary(binary) {
  if (!binary) return null;
  try {
    const cmd = process.platform === "win32" ? "where" : "which";
    const result = spawnSync(cmd, [binary], { encoding: "utf8", timeout: 5_000, windowsHide: true });
    if (result.status !== 0) return null;
    const first = String(result.stdout ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first ?? null;
  } catch {
    return null;
  }
}

function runWithTimeout(command, args, { input = null, timeoutMs = PROBE_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      resolve({ ok: false, error: String(e?.message ?? e) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      done({ ok: false, error: "timed out" });
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); if (stdout.length > 64_000) stdout = stdout.slice(0, 64_000); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); if (stderr.length > 64_000) stderr = stderr.slice(0, 64_000); });
    child.on("error", (e) => done({ ok: false, error: String(e?.message ?? e) }));
    child.on("close", (code) => done({ ok: code === 0, code, stdout, stderr }));
    if (input) {
      try { child.stdin.write(input); child.stdin.end(); } catch { /* closed already */ }
    } else {
      try { child.stdin.end(); } catch { /* closed already */ }
    }
  });
}

const firstVersionLine = (text) => {
  const line = String(text ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean) ?? "";
  return line.slice(0, 120) || null;
};

/** Whether the driver's sign-in evidence is present on this machine. */
export function authStatusOf(driver) {
  const evidence = driver.auth_evidence;
  if (!evidence) return "unknown";
  if (evidence.env) return process.env[evidence.env] ? "signed-in" : "not-signed-in";
  if (evidence.file) {
    try {
      return fs.existsSync(path.join(os.homedir(), evidence.file)) ? "signed-in" : "not-signed-in";
    } catch {
      return "unknown";
    }
  }
  return "unknown";
}

/** Probe one driver: binary on PATH, version, auth evidence. Never throws. */
export async function probeDriver(driver) {
  if (driver.id === "acp-registry") {
    const agents = loadConfig().acp_agents ?? [];
    return {
      available: agents.length > 0,
      version: null,
      auth_status: "unknown",
      reason: agents.length > 0 ? null : driver.missing,
    };
  }
  const binaryPath = whichBinary(driver.binary);
  if (!binaryPath) {
    return { available: false, version: null, auth_status: "not-signed-in", reason: driver.missing };
  }
  if (driver.kind === "acp") {
    // ACP handshake: initialize over stdio, then close. A binary that
    // answers initialize is a real ACP agent; one that does not is reported
    // as present-but-not-answering, not as working.
    const frame = `${acpInitializeFrame()}\n`;
    const result = await runWithTimeout(binaryPath, [], { input: frame });
    const answered = result.ok && /"jsonrpc"\s*:\s*"2\.0"/.test(result.stdout ?? "");
    return {
      available: answered,
      version: firstVersionLine(result.stdout) ?? firstVersionLine(result.stderr),
      auth_status: authStatusOf(driver),
      reason: answered ? null : `The \`${driver.binary}\` binary is installed but did not answer the ACP handshake${result.error ? ` (${result.error})` : ""}. Check that it speaks ACP over stdio.`,
    };
  }
  const result = await runWithTimeout(binaryPath, ["--version"]);
  const version = firstVersionLine(result.stdout) ?? firstVersionLine(result.stderr);
  return {
    available: true,
    version,
    auth_status: authStatusOf(driver),
    reason: null,
  };
}

/** All 11 drivers with their live status. Cached 60s; `force` re-probes. */
export async function driversStatus({ force = false } = {}) {
  const now = Date.now();
  if (!force && cached && now - cachedAt < CACHE_MS) return cached;
  const probed = await Promise.all(
    DRIVERS.map(async (driver) => driverStatusShape(driver, await probeDriver(driver))),
  );
  cached = probed;
  cachedAt = now;
  return probed;
}

/** Re-probe one driver, bypassing the cache. */
export async function probeDriverById(id) {
  const driver = driverById(id);
  if (!driver) return null;
  const status = driverStatusShape(driver, await probeDriver(driver));
  cached = null;
  return status;
}
