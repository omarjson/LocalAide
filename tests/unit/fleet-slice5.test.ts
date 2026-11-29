// Slice 5: fleet / hub / share clients / coding-agent drivers.
// Pure-module tests only — no Electron, no network, no real SSH.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLIENT_SCOPES,
  DRIVERS,
  acpInitializeFrame,
  admissionCheck,
  cleanScopes,
  clientScopesForRole,
  driverById,
  heatTier,
  normalizeAcpAgent,
  normalizeAdmission,
  normalizeFleetMachine,
  normalizeHubNode,
  normalizeShareClient,
  parseSshMetrics,
  scopeAllows,
  sshProbeArgs,
} from "../../electron/services/slice5.mjs";

// ---- driver registry ---------------------------------------------------------

test("all 11 coding-agent drivers are registered, each with its missing requirement", () => {
  assert.equal(DRIVERS.length, 11);
  const ids = DRIVERS.map((d) => d.id);
  assert.equal(new Set(ids).size, 11);
  for (const d of DRIVERS) {
    assert.ok(d.label, `${d.id} has a label`);
    assert.ok(["cli", "acp", "sdk", "cloud-cli"].includes(d.kind), `${d.id} has a known kind`);
    assert.ok(d.protocol, `${d.id} names its protocol`);
    assert.ok(d.auth, `${d.id} names its auth`);
    assert.ok(d.missing && d.missing.length > 10, `${d.id} states what is missing`);
  }
  assert.deepEqual(ids, [
    "claude-code", "claude-cloud", "codex", "cursor", "pi", "grok",
    "muse", "fx", "devin-cloud", "antigravity", "acp-registry",
  ]);
});

test("every driver except the registry names the CLI binary it needs", () => {
  for (const d of DRIVERS) {
    if (d.id === "acp-registry") assert.equal(d.binary, null);
    else assert.match(d.binary, /^[a-z0-9-]+$/, `${d.id} binary`);
  }
  assert.equal(driverById("pi").binary, "pi");
  assert.equal(driverById("codex").binary, "codex");
  assert.equal(driverById("nope"), null);
});

test("the ACP initialize frame is a valid JSON-RPC initialize request", () => {
  const frame = JSON.parse(acpInitializeFrame());
  assert.equal(frame.jsonrpc, "2.0");
  assert.equal(frame.method, "initialize");
  assert.equal(frame.params.clientInfo.name, "LocalAide");
});

// ---- scopes ------------------------------------------------------------------

test("scope gating: read/chat/write endpoints, terminal/filesystem grant nothing", () => {
  assert.ok(scopeAllows(["read"], "me"));
  assert.ok(!scopeAllows(["read"], "chat"));
  assert.ok(scopeAllows(["read", "chat"], "chat"));
  assert.ok(!scopeAllows(["read", "chat"], "threads_write"));
  assert.ok(scopeAllows(["read", "chat", "write"], "threads_write"));
  // A client holding only terminal/filesystem still reads nothing.
  assert.ok(!scopeAllows(["terminal", "filesystem"], "me"));
  assert.deepEqual(clientScopesForRole("remote"), ["read", "chat", "write"]);
  assert.deepEqual(clientScopesForRole("viewer"), ["read"]);
});

test("cleanScopes drops unknown scopes and never returns empty", () => {
  assert.deepEqual(cleanScopes(["read", "bogus", "chat", "read"]), ["read", "chat"]);
  assert.deepEqual(cleanScopes(["bogus"]), ["read"]);
  assert.deepEqual(cleanScopes("read"), ["read"]);
  assert.deepEqual(CLIENT_SCOPES, ["read", "chat", "write", "terminal", "filesystem", "mcp", "memory_sync"]);
});

// ---- share clients -------------------------------------------------------------

test("normalizeShareClient: defaults, kind, and expiry", () => {
  const c = normalizeShareClient({ label: " phone ", kind: "headless", scopes: ["read", "chat"] });
  assert.equal(c.label, "phone");
  assert.equal(c.kind, "headless");
  assert.deepEqual(c.scopes, ["read", "chat"]);
  assert.equal(c.revoked, false);
  assert.equal(c.expires_at, null);
  assert.ok(c.id.startsWith("client_"));
  const kept = normalizeShareClient({ scopes: ["write"] }, c);
  assert.equal(kept.id, c.id);
  assert.deepEqual(kept.scopes, ["write"]);
});

// ---- fleet machines --------------------------------------------------------------

test("normalizeFleetMachine: remote needs a host, local forbids one, cloud is ephemeral", () => {
  assert.throws(() => normalizeFleetMachine({ kind: "remote", label: "x" }), /host/);
  assert.throws(() => normalizeFleetMachine({ kind: "local", label: "x", host: "h" }), /no host/);
  const cloud = normalizeFleetMachine({ kind: "cloud", label: "c", host: "h.example.com" });
  assert.equal(cloud.ephemeral, true);
  const remote = normalizeFleetMachine({ kind: "remote", label: "r", host: " h.example.com ", port: "2222", user: "omar" });
  assert.equal(remote.host, "h.example.com");
  assert.equal(remote.port, 2222);
  assert.equal(remote.user, "omar");
  assert.equal(remote.ephemeral, false);
  assert.equal(remote.status, "unknown");
});

// ---- hub nodes ---------------------------------------------------------------------

test("normalizeHubNode: needs a name and an http(s) URL", () => {
  assert.throws(() => normalizeHubNode({ label: "n", base_url: "not-a-url" }), /http/);
  const n = normalizeHubNode({ label: "phone", base_url: "https://x.trycloudflare.com/" });
  assert.equal(n.base_url, "https://x.trycloudflare.com");
  assert.deepEqual(n.scopes, ["read"]);
});

// ---- admission ----------------------------------------------------------------------

test("admission: open by default, allow-listed refuses strangers, wildcards match subdomains", () => {
  assert.deepEqual(normalizeAdmission({}).mode, "open");
  assert.ok(admissionCheck({ mode: "open", hosts: [] }, "anything.example.com").admitted);
  const policy = normalizeAdmission({
    mode: "allow-listed",
    hosts: [{ pattern: "*.example.com", allowed: true, scopes: ["read"] }, { pattern: "bad.example.com", allowed: false }],
  });
  assert.ok(!admissionCheck(policy, "other.com").admitted);
  assert.ok(admissionCheck(policy, "a.example.com").admitted);
  assert.ok(!admissionCheck(policy, "bad.example.com").admitted);
  assert.ok(admissionCheck({ mode: "open", hosts: [{ pattern: "nope.com", allowed: false }] }, "nope.com").admitted === false);
});

// ---- heat tiers -------------------------------------------------------------------------

test("heatTier follows the hotter of load-per-core and memory used", () => {
  const base = { load1: 0.1, cpus: 4, memUsed: 1, memTotal: 16 };
  assert.equal(heatTier(base), "cool");
  assert.equal(heatTier({ ...base, load1: 2.2 }), "warm");
  assert.equal(heatTier({ ...base, memUsed: 13 }), "hot");
  assert.equal(heatTier({ ...base, memUsed: 15 }), "critical");
  assert.equal(heatTier({ ...base, load1: 4 }), "critical");
});

// ---- SSH ----------------------------------------------------------------------------------

test("sshProbeArgs uses the system ssh binary, batch mode, and accept-new host keys", () => {
  const args = sshProbeArgs({ host: "h.example.com", port: 2222, user: "omar" });
  assert.ok(args.includes("BatchMode=yes"));
  assert.ok(args.includes("StrictHostKeyChecking=accept-new"));
  assert.ok(args.includes("-p") && args.includes("2222"));
  assert.ok(args.includes("omar@h.example.com"));
  assert.equal(args[args.length - 1], "true");
});

test("parseSshMetrics reads Linux load averages and free memory", () => {
  const parsed = parseSshMetrics("0.42 0.50 0.61 1/234 5678\n8192 4096\n");
  assert.equal(parsed.load1, 0.42);
  assert.equal(parsed.load5, 0.5);
  assert.equal(parsed.mem_total_mb, 8192);
  assert.equal(parsed.mem_used_mb, 4096);
  assert.equal(parseSshMetrics("garbage\n"), null);
});

// ---- ACP registry --------------------------------------------------------------------------

test("normalizeAcpAgent: needs a name and one command; shell pipelines are refused", () => {
  assert.throws(() => normalizeAcpAgent({ label: "x", command: "a; rm -rf /" }), /pipeline/);
  assert.throws(() => normalizeAcpAgent({ label: "x" }), /command/);
  const a = normalizeAcpAgent({ label: "Mine", command: "my-agent", args: ["--stdio"], models: ["m1", "m2"] });
  assert.equal(a.command, "my-agent");
  assert.deepEqual(a.args, ["--stdio"]);
  assert.deepEqual(a.models, ["m1", "m2"]);
  assert.ok(a.id.startsWith("acp_"));
});
