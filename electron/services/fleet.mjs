// Fleet / hub / remote machines / Connect: config-backed registries plus
// the live probes. SSH goes through the system `ssh` binary (OpenSSH) —
// no new dependency; the VM already has it, and the choice is recorded in
// the progress notes. Remote hosts need LocalAide installed to launch; the
// launch command is stored per machine and runs over SSH verbatim.
//
// Hub proxying is deliberately narrow: a node is another LocalAide instance
// whose share server needs its pairing token, and LocalAide does not store
// other machines' tokens — so `hubProxy` only reaches the node's public
// `/health` endpoint. Authenticated relaying is an honest placeholder, not
// a silent gap.

import os from "node:os";
import { spawn } from "node:child_process";
import { AppError } from "../core/errors.mjs";
import { loadConfig, updateConfig } from "../core/config.mjs";
import { admissionCheck, heatTier, normalizeAcpAgent, normalizeFleetMachine, normalizeHubNode, parseSshMetrics, sshProbeArgs, SSH_METRICS_COMMAND } from "./slice5.mjs";
import { listThreads } from "./threads.mjs";
import { engineStatus } from "./engine.mjs";
import { shareStatus } from "./share.mjs";
import { availableMemoryBytes } from "./memstat.mjs";

const nowSecs = () => Math.floor(Date.now() / 1000);

function appVersion() {
  try {
    return process.env.npm_package_version ?? "0.2.6";
  } catch {
    return "0.2.6";
  }
}

/** This machine: hostname, hardware, load, live threads, engine, share. */
export function localMachine() {
  const cpus = os.cpus().length;
  const memTotal = os.totalmem();
  const memFree = availableMemoryBytes();
  const memUsed = memTotal - memFree;
  const [load1, load5, load15] = os.loadavg();
  let threads = 0;
  try { threads = listThreads().length; } catch { threads = 0; }
  return {
    kind: "local",
    label: os.hostname(),
    host: null,
    platform: os.platform(),
    arch: os.arch(),
    cpus,
    mem_total: memTotal,
    mem_free: memFree,
    uptime_secs: Math.floor(os.uptime()),
    load1, load5, load15,
    heat: heatTier({ load1, cpus, memUsed, memTotal }),
    threads,
    engine: engineStatus(),
    share: shareStatus(),
    version: appVersion(),
  };
}

const machines = () => loadConfig().fleet_machines ?? [];
const saveMachines = (list) => updateConfig((c) => { c.fleet_machines = list; });

export function fleetGet() {
  const cfg = loadConfig();
  return {
    local: localMachine(),
    machines: machines(),
    nodes: cfg.hub_nodes ?? [],
    admission: cfg.network_admission ?? { mode: "open", hosts: [] },
    acp_agents: cfg.acp_agents ?? [],
  };
}

export function fleetMachineSave(input) {
  const current = machines().find((m) => m.id === input?.id);
  const clean = normalizeFleetMachine(input, current ?? {});
  if (clean.kind !== "local" && clean.host) {
    const check = admissionCheck(loadConfig().network_admission ?? {}, clean.host);
    if (!check.admitted) throw AppError.invalidInput(check.reason);
  }
  const list = current ? machines().map((m) => (m.id === clean.id ? clean : m)) : [...machines(), clean];
  saveMachines(list);
  return clean;
}

export function fleetMachineRemove(id) {
  const list = machines().filter((m) => m.id !== id);
  saveMachines(list);
  return list;
}

function runSsh(args, timeoutMs = 15_000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      resolve({ ok: false, error: String(e?.message ?? e) });
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const done = (result) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* gone */ }
      done({ ok: false, error: "timed out" });
    }, timeoutMs);
    child.stdout.on("data", (c) => { stdout += c.toString(); if (stdout.length > 64_000) stdout = stdout.slice(0, 64_000); });
    child.stderr.on("data", (c) => { stderr += c.toString(); if (stderr.length > 64_000) stderr = stderr.slice(0, 64_000); });
    child.on("error", (e) => done({ ok: false, error: String(e?.message ?? e) }));
    child.on("close", (code) => done({ ok: code === 0, code, stdout, stderr }));
  });
}

const touchProbe = (machine, patch) => {
  const list = machines().map((m) => (m.id === machine.id ? { ...m, ...patch } : m));
  saveMachines(list);
  return list.find((m) => m.id === machine.id);
};

/** SSH-probe a remote/cloud machine: is it reachable, and what does it report? */
export async function fleetMachineProbe(id) {
  const machine = machines().find((m) => m.id === id);
  if (!machine) throw AppError.invalidInput("That machine is not in the fleet.");
  if (machine.kind === "local") return { ...machine, status: "online", last_error: null };
  const check = admissionCheck(loadConfig().network_admission ?? {}, machine.host);
  if (!check.admitted) {
    return touchProbe(machine, { status: "admission-denied", last_probe_at: nowSecs(), last_error: check.reason });
  }
  const result = await runSsh(sshProbeArgs({ host: machine.host, port: machine.port, user: machine.user }));
  if (!result.ok) {
    const error = (result.stderr.trim().split("\n").pop() ?? result.error ?? "SSH failed").slice(0, 200) || "SSH failed.";
    return touchProbe(machine, { status: "unreachable", last_probe_at: nowSecs(), last_error: error });
  }
  return touchProbe(machine, { status: "online", last_probe_at: nowSecs(), last_error: null });
}

/** Best-effort metrics from a remote host over SSH (Linux load + memory). */
export async function fleetMachineMetrics(id) {
  const machine = machines().find((m) => m.id === id);
  if (!machine) throw AppError.invalidInput("That machine is not in the fleet.");
  if (machine.kind === "local") {
    const local = localMachine();
    return { load1: local.load1, load5: local.load5, load15: local.load15, mem_total_mb: Math.round(local.mem_total / 1024 / 1024), mem_used_mb: Math.round((local.mem_total - local.mem_free) / 1024 / 1024), heat: local.heat };
  }
  const check = admissionCheck(loadConfig().network_admission ?? {}, machine.host);
  if (!check.admitted) throw AppError.invalidInput(check.reason);
  const result = await runSsh([...sshProbeArgs({ host: machine.host, port: machine.port, user: machine.user }).slice(0, -1), SSH_METRICS_COMMAND]);
  const parsed = parseSshMetrics(result.stdout);
  if (!result.ok || !parsed) {
    throw AppError.invalidInput("The host answered the probe but did not report metrics. It may not be Linux, or `free` may be missing.");
  }
  const heat = heatTier({ load1: parsed.load1, cpus: null, memUsed: parsed.mem_used_mb, memTotal: parsed.mem_total_mb });
  const metrics = { ...parsed, heat };
  touchProbe(machine, { metrics, last_probe_at: nowSecs() });
  return metrics;
}

/** Launch LocalAide on a remote host over SSH, with the machine's stored command. */
export async function fleetMachineLaunch(id) {
  const machine = machines().find((m) => m.id === id);
  if (!machine) throw AppError.invalidInput("That machine is not in the fleet.");
  if (machine.kind === "local") throw AppError.invalidInput("This machine is already running.");
  const check = admissionCheck(loadConfig().network_admission ?? {}, machine.host);
  if (!check.admitted) throw AppError.invalidInput(check.reason);
  const command = machine.launch_command ?? "localaide --headless";
  const args = [...sshProbeArgs({ host: machine.host, port: machine.port, user: machine.user }).slice(0, -1), command];
  const result = await runSsh(args, 30_000);
  return {
    ok: result.ok,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`.trim().slice(0, 2_000),
    hint: result.ok ? null : "The remote host needs LocalAide installed and `localaide` on its PATH.",
  };
}

// ---- Hub nodes ---------------------------------------------------------------

const nodes = () => loadConfig().hub_nodes ?? [];
const saveNodes = (list) => updateConfig((c) => { c.hub_nodes = list; });

export function hubNodeSave(input) {
  const current = nodes().find((n) => n.id === input?.id);
  const clean = normalizeHubNode(input, current ?? {});
  const list = current ? nodes().map((n) => (n.id === clean.id ? clean : n)) : [...nodes(), clean];
  saveNodes(list);
  return clean;
}

export function hubNodeRemove(id) {
  const list = nodes().filter((n) => n.id !== id);
  saveNodes(list);
  return list;
}

/**
 * Node-to-hub proxying, as far as it honestly goes: the node's public
 * `/health` endpoint (no token needed). Authenticated proxying would need
 * the node's pairing token, which LocalAide does not store — see the
 * progress notes. Any other path is refused, not proxied.
 */
export async function hubProxy(id, pathName = "/health") {
  const node = nodes().find((n) => n.id === id);
  if (!node) throw AppError.invalidInput("That node is not enrolled.");
  if (pathName !== "/health") {
    throw AppError.invalidInput("Only the node's public /health endpoint is proxied. Authenticated relaying needs the node's pairing token, which this hub does not store.");
  }
  const stamp = nowSecs();
  try {
    const response = await fetch(`${node.base_url}/health`, { signal: AbortSignal.timeout(10_000) });
    const body = await response.text();
    const ok = response.ok;
    const patch = { status: ok ? "online" : "offline", last_seen_at: ok ? stamp : node.last_seen_at, last_error: ok ? null : `The node answered ${response.status}.` };
    saveNodes(nodes().map((n) => (n.id === node.id ? { ...n, ...patch } : n)));
    return { ok, status: response.status, body: body.slice(0, 500) };
  } catch (e) {
    saveNodes(nodes().map((n) => (n.id === node.id ? { ...n, status: "offline", last_error: String(e?.message ?? e).slice(0, 200) } : n)));
    return { ok: false, status: null, body: null, error: String(e?.message ?? e).slice(0, 200) };
  }
}

// ---- GOAT Connect equivalent ---------------------------------------------------
// GOAT's own Connect is switched OFF in GOAT itself, so there is nothing to
// copy. LocalAide's equivalent is its own share tunnel + pairing: link this
// instance (publish the share URL), check that the public URL actually
// answers from the internet, and unpublish. No cloud account, no relay.

export async function connectStatus() {
  const status = shareStatus();
  if (!status.on || !status.url) {
    return { linked: false, url: null, reachable: null, checked_at: null, requests: status.requests };
  }
  let reachable = null;
  try {
    const response = await fetch(`${status.url.replace(/\/+$/, "")}/health`, { signal: AbortSignal.timeout(10_000) });
    reachable = response.ok;
  } catch {
    reachable = false;
  }
  return { linked: true, url: status.url, reachable, checked_at: nowSecs(), requests: status.requests };
}

// ---- Generic ACP registry ------------------------------------------------------

export function acpAgentsList() {
  return loadConfig().acp_agents ?? [];
}

export function acpAgentSave(input) {
  const current = acpAgentsList().find((a) => a.id === input?.id);
  const clean = normalizeAcpAgent(input, current ?? {});
  const list = current ? acpAgentsList().map((a) => (a.id === clean.id ? clean : a)) : [...acpAgentsList(), clean];
  updateConfig((c) => { c.acp_agents = list; });
  return clean;
}

export function acpAgentRemove(id) {
  const list = acpAgentsList().filter((a) => a.id !== id);
  updateConfig((c) => { c.acp_agents = list; });
  return list;
}
