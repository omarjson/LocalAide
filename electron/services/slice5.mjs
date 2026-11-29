// Slice 5 validators + registries: the pure, testable half of the
// Machine / Connect / hub / fleet / provider work. Each normalizer takes
// untrusted input and either returns a clean value or throws
// AppError.invalidInput; the IPC table merges the result into config.json,
// so a bad write can never corrupt the stored settings.
//
// Two honest limits live here on purpose:
// - The share server exposes read/chat/write endpoints only. The `terminal`
//   and `filesystem` scopes are stored and shown, but no share endpoint
//   exposes a terminal or the filesystem yet, so there is nothing to gate
//   with them today (see scopeAllows / SCOPE_ENDPOINTS).
// - No cloud provisioning exists: a "cloud" machine is enrolled exactly
//   like a remote host, and a disposable machine is a registry entry with
//   `ephemeral: true` — retiring it removes the entry, it does not destroy
//   a real machine (see normalizeFleetMachine).

import { AppError } from "../core/errors.mjs";

const bad = (message) => {
  throw AppError.invalidInput(message);
};

const isObj = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const cleanStr = (value, max) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
};
const boolOf = (value, fallback) => (typeof value === "boolean" ? value : fallback);
const intOf = (value, fallback, min, max) => {
  const n = typeof value === "number" ? Math.floor(value) : Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
};
const newId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0")}`;

// ---- Pairing scopes --------------------------------------------------------
// GOAT's scoped grants (AuthEnvironmentScope / AuthStandardClientScopes):
// write access, terminal read, filesystem read. LocalAide keeps the same
// shape with plain names; `read` and `chat` cover what the share server
// actually serves today.

export const CLIENT_SCOPES = ["read", "chat", "write", "terminal", "filesystem", "mcp", "memory_sync"];

export const SCOPE_LABELS = {
  read: "Read — see conversations and the current model",
  chat: "Chat — send messages and answer approvals",
  write: "Write — save conversations from the link",
  terminal: "Terminal — run commands (no share endpoint exposes this yet)",
  filesystem: "Filesystem — read files (no share endpoint exposes this yet)",
  mcp: "MCP — use this LocalAide as an MCP server over /mcp",
  memory_sync: "Memory sync — push and pull memory notes with the hub",
};

/** The scopes a share endpoint needs. `null` = the page itself (any valid token). */
export const SCOPE_ENDPOINTS = {
  me: "read",
  threads_read: "read",
  pair_code: "read",
  chat: "chat",
  decide: "chat",
  cancel: "chat",
  selftest: "chat",
  threads_write: "write",
  mcp: "mcp",
  memory_sync: "memory_sync",
};

/** True when the granted scopes cover the endpoint. Terminal/filesystem are never required by a share endpoint. */
export function scopeAllows(scopes, endpoint) {
  const needed = SCOPE_ENDPOINTS[endpoint];
  if (!needed) return true;
  return Array.isArray(scopes) && scopes.includes(needed);
}

/** The scopes a session pairing token grants: viewers read, remote links do everything the server serves. */
export function clientScopesForRole(role) {
  return role === "remote" ? ["read", "chat", "write"] : ["read"];
}

export function cleanScopes(input, fallback = ["read"]) {
  if (!Array.isArray(input)) return [...fallback];
  const kept = [...new Set(input.filter((s) => CLIENT_SCOPES.includes(s)))];
  return kept.length > 0 ? kept : [...fallback];
}

// ---- Share clients / headless tokens ---------------------------------------
// One store, two kinds: `pairing` clients are issued from Settings → Share,
// `headless` tokens are the headless auth control plane (GOAT's `goat auth`
// scoped bearer tokens). Only the SHA-256 of a token is ever stored; the
// plain token is shown once at issue time and never again.

export const SHARE_CLIENT_KINDS = ["pairing", "headless"];

export function normalizeShareClient(input, current = {}) {
  const next = isObj(input) ? input : {};
  const label = cleanStr(next.label, 80) ?? cleanStr(current.label, 80) ?? "Unnamed client";
  const kind = SHARE_CLIENT_KINDS.includes(next.kind) ? next.kind : (SHARE_CLIENT_KINDS.includes(current.kind) ? current.kind : "pairing");
  const scopes = cleanScopes(next.scopes ?? current.scopes, kind === "headless" ? ["read", "chat"] : ["read"]);
  const expiresAt = next.expires_at === null || next.expires_at === undefined
    ? (current.expires_at ?? null)
    : intOf(next.expires_at, null, 0, 4102444800);
  return {
    id: typeof current.id === "string" && current.id ? current.id : newId("client"),
    label,
    kind,
    scopes,
    token_hash: typeof current.token_hash === "string" ? current.token_hash : "",
    created_at: typeof current.created_at === "number" ? current.created_at : Math.floor(Date.now() / 1000),
    expires_at: expiresAt,
    last_seen_at: typeof current.last_seen_at === "number" ? current.last_seen_at : null,
    revoked: boolOf(next.revoked, current.revoked ?? false),
  };
}

export function shareClientPublic(client) {
  const { token_hash: _hash, ...rest } = client ?? {};
  return rest;
}

// ---- Fleet machines ---------------------------------------------------------

export const MACHINE_KINDS = ["local", "remote", "cloud", "node"];
export const MACHINE_STATUSES = ["unknown", "online", "offline", "unreachable", "admission-denied"];

export function normalizeFleetMachine(input, current = {}) {
  const next = isObj(input) ? input : {};
  const kind = MACHINE_KINDS.includes(next.kind) ? next.kind : (MACHINE_KINDS.includes(current.kind) ? current.kind : "remote");
  const label = cleanStr(next.label, 80) ?? cleanStr(current.label, 80);
  const host = cleanStr(next.host, 253) ?? cleanStr(current.host, 253);
  if (!label) bad("Give the machine a name (up to 80 characters).");
  if (kind !== "local" && !host) bad("Give the machine a host name or address.");
  if (kind === "local" && host) bad("The local machine needs no host — leave it blank.");
  const port = intOf(next.port ?? current.port, 22, 1, 65535);
  const user = cleanStr(next.user, 64) ?? cleanStr(current.user, 64) ?? null;
  return {
    id: typeof current.id === "string" && current.id ? current.id : newId("machine"),
    kind,
    label,
    host: kind === "local" ? null : host,
    port,
    user,
    // Cloud provisioning needs a cloud account Omar does not have: a cloud
    // machine is enrolled the same way as a remote host, and `ephemeral`
    // only marks it disposable in the registry — retiring it removes the
    // entry, it does not destroy a real machine.
    ephemeral: boolOf(next.ephemeral, current.ephemeral ?? kind === "cloud"),
    launch_command: cleanStr(next.launch_command, 500) ?? cleanStr(current.launch_command, 500) ?? null,
    status: MACHINE_STATUSES.includes(current.status) ? current.status : "unknown",
    last_probe_at: typeof current.last_probe_at === "number" ? current.last_probe_at : null,
    last_error: typeof current.last_error === "string" ? current.last_error : null,
    metrics: isObj(current.metrics) ? current.metrics : null,
  };
}

// ---- Hub nodes ---------------------------------------------------------------

export function normalizeHubNode(input, current = {}) {
  const next = isObj(input) ? input : {};
  const label = cleanStr(next.label, 80) ?? cleanStr(current.label, 80);
  const baseUrl = cleanStr(next.base_url, 500) ?? cleanStr(current.base_url, 500);
  if (!label) bad("Give the node a name (up to 80 characters).");
  if (!baseUrl || !/^https?:\/\/[^/]+/.test(baseUrl)) {
    bad("Give the node its share URL, starting with http:// or https://.");
  }
  return {
    id: typeof current.id === "string" && current.id ? current.id : newId("node"),
    label,
    base_url: baseUrl.replace(/\/+$/, ""),
    scopes: cleanScopes(next.scopes ?? current.scopes, ["read"]),
    status: ["unknown", "online", "offline"].includes(current.status) ? current.status : "unknown",
    last_seen_at: typeof current.last_seen_at === "number" ? current.last_seen_at : null,
    last_error: typeof current.last_error === "string" ? current.last_error : null,
  };
}

// ---- Network access controls -------------------------------------------------

export const ADMISSION_MODES = ["open", "allow-listed"];

export function normalizeAdmission(input, current = {}) {
  const next = isObj(input) ? input : {};
  const mode = ADMISSION_MODES.includes(next.mode) ? next.mode : (ADMISSION_MODES.includes(current.mode) ? current.mode : "open");
  const hosts = Array.isArray(next.hosts) ? next.hosts : (Array.isArray(current.hosts) ? current.hosts : []);
  const cleanHosts = [];
  for (const h of hosts) {
    if (!isObj(h)) continue;
    const pattern = cleanStr(h.pattern, 253);
    if (!pattern) continue;
    cleanHosts.push({
      pattern,
      allowed: boolOf(h.allowed, true),
      scopes: cleanScopes(h.scopes, ["read", "chat"]),
    });
  }
  return { mode, hosts: cleanHosts };
}

/** Does the admission policy let this host in? `*.example.com` matches subdomains. */
export function admissionCheck(admission, host) {
  const policy = normalizeAdmission(admission ?? {});
  const name = String(host ?? "").trim().toLowerCase();
  if (!name) return { admitted: false, reason: "No host given." };
  const match = policy.hosts.find((h) => h.pattern.toLowerCase() === name)
    ?? policy.hosts.find((h) => {
      const p = h.pattern.toLowerCase();
      if (p.startsWith("*.")) return name.endsWith(p.slice(1)) || name === p.slice(2);
      return false;
    });
  if (match) {
    return match.allowed
      ? { admitted: true, reason: null, scopes: match.scopes }
      : { admitted: false, reason: `"${name}" is denied by the network admission policy.` };
  }
  if (policy.mode === "open") return { admitted: true, reason: null, scopes: ["read", "chat"] };
  return { admitted: false, reason: `"${name}" is not on the admitted-hosts list.` };
}

// ---- Fleet heat tiers --------------------------------------------------------
// GOAT's fleet-heat: how busy a host looks. Load is the 1-minute load
// average divided by CPU count, memory is used/total; the hotter of the two
// decides the tier.

export const HEAT_TIERS = ["cool", "warm", "hot", "critical"];

export function heatTier({ load1, cpus, memUsed, memTotal }) {
  const loadRatio = typeof load1 === "number" && typeof cpus === "number" && cpus > 0 ? load1 / cpus : 0;
  const memRatio = typeof memUsed === "number" && typeof memTotal === "number" && memTotal > 0 ? memUsed / memTotal : 0;
  const ratio = Math.max(loadRatio, memRatio);
  if (ratio >= 0.9) return "critical";
  if (ratio >= 0.75) return "hot";
  if (ratio >= 0.5) return "warm";
  return "cool";
}

// ---- SSH ---------------------------------------------------------------------
// LocalAide uses the system `ssh` binary (OpenSSH) — no new dependency.
// StrictHostKeyChecking=accept-new matches the repo's own hermes-vm practice:
// first contact records the key, later contact verifies it.

export function sshProbeArgs({ host, port = 22, user = null, timeoutSecs = 8 }) {
  const target = user ? `${user}@${host}` : host;
  return [
    "-o", "BatchMode=yes",
    "-o", `ConnectTimeout=${timeoutSecs}`,
    "-o", "StrictHostKeyChecking=accept-new",
    "-p", String(port),
    target,
    "true",
  ];
}

/** Best-effort remote metrics over SSH: load averages + memory, Linux-style. */
export const SSH_METRICS_COMMAND = "cat /proc/loadavg; free -m | awk 'NR==2{print $2, $3}'; uptime -s 2>/dev/null || true";

export function parseSshMetrics(stdout) {
  const text = String(stdout ?? "");
  const load = text.match(/^\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/m);
  const mem = text.match(/^(\d+)\s+(\d+)\s*$/m);
  if (!load && !mem) return null;
  return {
    load1: load ? Number(load[1]) : null,
    load5: load ? Number(load[2]) : null,
    load15: load ? Number(load[3]) : null,
    mem_total_mb: mem ? Number(mem[1]) : null,
    mem_used_mb: mem ? Number(mem[2]) : null,
  };
}

// ---- Coding-agent provider drivers -------------------------------------------
// GOAT drives coding agents as providers: Claude Code / Codex spawn their
// local CLI, Pi / Grok / FX / Antigravity speak ACP (JSON-RPC over stdio),
// Cursor / Muse drive their SDKs, Devin / Claude Cloud go through a cloud
// CLI + relay. Omar has none of these CLIs installed and no subscriptions,
// so every driver reports itself inert until its binary (and account) shows
// up — never a fake working provider. `auth_evidence` is what the driver
// checks for a sign-in: an env var or a well-known file; `null` means the
// driver has no checkable credential on disk (OS keychain / SDK login) and
// its auth status stays "unknown" until the user signs in from the driver.

export const DRIVER_KINDS = ["cli", "acp", "sdk", "cloud-cli"];

export const DRIVERS = [
  {
    id: "claude-code", label: "Claude Code", kind: "cli", binary: "claude",
    protocol: "Local `claude` CLI subprocess (GOAT ClaudeDriver)",
    auth: "Claude subscription, signed in with `claude login`",
    auth_evidence: { file: ".claude.json" },
    missing: "Install the `claude` CLI and sign in with `claude login`.",
  },
  {
    id: "claude-cloud", label: "Claude Cloud", kind: "cloud-cli", binary: "claude",
    protocol: "Cloud `claude` CLI subprocess + session/login receipts",
    auth: "Claude Cloud session, signed in from the cloud CLI",
    auth_evidence: null,
    missing: "Install the `claude` CLI and sign in to a Claude Cloud session.",
  },
  {
    id: "codex", label: "Codex", kind: "cli", binary: "codex",
    protocol: "Local `codex` CLI subprocess (GOAT CodexDriver)",
    auth: "ChatGPT / OpenAI account, signed in with `codex login`",
    auth_evidence: { file: ".codex/auth.json" },
    missing: "Install the `codex` CLI and sign in with `codex login`.",
  },
  {
    id: "cursor", label: "Cursor", kind: "sdk", binary: "cursor-agent",
    protocol: "Cursor agent SDK / CLI (GOAT @cursor/sdk); cloud sessions via CursorCloudDriver",
    auth: "Cursor account, SDK login stored in the OS keychain",
    auth_evidence: null,
    missing: "Install Cursor (or the `cursor-agent` CLI) and sign in to a Cursor account.",
  },
  {
    id: "pi", label: "Pi", kind: "acp", binary: "pi",
    protocol: "ACP agent: JSON-RPC over stdio to the `pi` CLI (Omo variant: same protocol, `omo` agent)",
    auth: "Pi account / API key, as the `pi` CLI itself holds it",
    auth_evidence: null,
    missing: "Install the `pi` CLI and sign in.",
  },
  {
    id: "grok", label: "Grok", kind: "acp", binary: "grok",
    protocol: "ACP agent via JSON-RPC over stdio (effect-acp)",
    auth: "xAI API key, stored as XAI_API_KEY",
    auth_evidence: { env: "XAI_API_KEY" },
    missing: "Set the XAI_API_KEY and install the Grok ACP agent (`grok`).",
  },
  {
    id: "muse", label: "Muse", kind: "sdk", binary: "muse",
    protocol: "Muse agent SDK / CLI (GOAT @muse-code/sdk)",
    auth: "Muse account, signed in through the SDK",
    auth_evidence: null,
    missing: "Install the `muse` CLI / SDK and sign in to a Muse account.",
  },
  {
    id: "fx", label: "FX", kind: "acp", binary: "fx",
    protocol: "ACP agent via JSON-RPC over stdio (effect-acp)",
    auth: "FX account, as the `fx` CLI itself holds it",
    auth_evidence: null,
    missing: "Install the `fx` CLI and sign in.",
  },
  {
    id: "devin-cloud", label: "Devin Cloud", kind: "cloud-cli", binary: "devin",
    protocol: "Devin CLI subprocess + cloud relay for cloud sessions",
    auth: "Devin account, signed in with `devin login`",
    auth_evidence: null,
    missing: "Install the `devin` CLI and sign in to a Devin account.",
  },
  {
    id: "antigravity", label: "Antigravity", kind: "acp", binary: "antigravity",
    protocol: "ACP agent via JSON-RPC over stdio (GOAT AntigravityDriver)",
    auth: "Google / Antigravity account, signed in through Antigravity",
    auth_evidence: null,
    missing: "Install Antigravity and its agent runtime — no standalone `antigravity` CLI exists.",
  },
  {
    id: "acp-registry", label: "Custom ACP agents", kind: "acp", binary: null,
    protocol: "User-registered ACP agents: any command + args, JSON-RPC over stdio",
    auth: "Whatever the registered agent itself needs",
    auth_evidence: null,
    missing: "Register a custom ACP agent (command + args) in Settings → Coding agents.",
  },
];

export const driverById = (id) => DRIVERS.find((d) => d.id === id) ?? null;

/** One driver's status shape, as `drivers_status` returns it. */
export function driverStatusShape(driver, probe) {
  return {
    id: driver.id,
    label: driver.label,
    kind: driver.kind,
    binary: driver.binary,
    protocol: driver.protocol,
    auth: driver.auth,
    available: probe.available,
    version: probe.version ?? null,
    auth_status: probe.auth_status ?? "unknown",
    models: [],
    models_note: "This driver reports its models per session, not up front.",
    reason: probe.available ? null : probe.reason ?? driver.missing,
  };
}

// ---- Generic ACP registry ------------------------------------------------------

export function normalizeAcpAgent(input, current = {}) {
  const next = isObj(input) ? input : {};
  const label = cleanStr(next.label, 80) ?? cleanStr(current.label, 80);
  const command = cleanStr(next.command, 200) ?? cleanStr(current.command, 200);
  if (!label) bad("Give the agent a name (up to 80 characters).");
  if (!command) bad("Give the agent a command to run (for example `my-agent`).");
  if (/[;&|><`$]/.test(command)) bad("The command must be one program name or path, not a shell pipeline.");
  const args = Array.isArray(next.args ?? current.args)
    ? (next.args ?? current.args).filter((a) => typeof a === "string" && a.length <= 200).slice(0, 32)
    : [];
  const models = Array.isArray(next.models ?? current.models)
    ? (next.models ?? current.models).filter((m) => typeof m === "string" && m.trim().length <= 120).map((m) => m.trim()).slice(0, 32)
    : [];
  return {
    id: typeof current.id === "string" && current.id ? current.id : newId("acp"),
    label,
    command,
    args,
    models,
    env: isObj(next.env ?? current.env) ? next.env ?? current.env : {},
  };
}

/** The ACP `initialize` handshake frame (JSON-RPC over stdio, newline-delimited). */
export function acpInitializeFrame() {
  return JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: true, writeTextFile: false } },
      clientInfo: { name: "LocalAide", version: "0.2.6" },
    },
  });
}
