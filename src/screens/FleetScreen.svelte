<script lang="ts">
  // Fleet (slice 5): every connected machine in one view — this computer,
  // enrolled remote/cloud hosts, hub child nodes — plus the Connect link,
  // network admission, and headless tokens. GOAT's fleet page is the shape;
  // the data is LocalAide's own registries (config.json), SSH probes through
  // the system `ssh` binary, and the share tunnel for Connect.
  import { onMount } from "svelte";
  import Button from "../components/Button.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import ErrorBanner from "../components/ErrorBanner.svelte";
  import Icon from "../components/Icon.svelte";
  import PageHeader from "../components/PageHeader.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { describeError } from "../lib/api/errors";
  import { openChat } from "../lib/chats.svelte";
  import { screenRequest } from "../lib/nav.svelte";
  import { formatBytes } from "../lib/format";
  import { refreshShare, setShare } from "../lib/share.svelte";
  import type {
    AdmissionPolicy,
    ConnectStatus,
    FleetMachine,
    FleetState,
    HeadlessStatus,
    HubNode,
    ShareClient,
    SubagentRow,
  } from "../lib/api/bindings";

  const SCOPES = ["read", "chat", "write", "terminal", "filesystem"] as const;
  const SCOPE_HINT: Record<string, string> = {
    read: "Read",
    chat: "Chat",
    write: "Write",
    terminal: "Terminal",
    filesystem: "Filesystem",
  };

  let fleet = $state<FleetState | null>(null);
  let connect = $state<ConnectStatus | null>(null);
  let headless = $state<HeadlessStatus | null>(null);
  let clients = $state<ShareClient[]>([]);
  let loading = $state(true);
  let errorMsg = $state<string | null>(null);
  let errorFix = $state<string | null>(null);
  let busy = $state<string | null>(null);
  let notice = $state<string | null>(null);

  // Add-machine form
  let mLabel = $state("");
  let mKind = $state<"remote" | "cloud">("remote");
  let mHost = $state("");
  let mPort = $state("22");
  let mUser = $state("");
  let mLaunch = $state("");
  // Add-node form
  let nLabel = $state("");
  let nUrl = $state("");
  // Admission form
  let aPattern = $state("");
  // Headless token form
  let tLabel = $state("");
  let tScopes = $state<string[]>(["read", "chat"]);
  let tDays = $state("30");
  let issuedToken = $state<string | null>(null);
  let issuedLabel = $state<string | null>(null);

  // Slice 6: running subagents (live child workers under their parent thread).
  let subagents = $state<SubagentRow[]>([]);
  let subagentsError = $state<string | null>(null);

  const loadSubagents = async () => {
    try {
      subagents = await api.subagentsList();
    } catch (e: unknown) {
      subagentsError = errorMessage(e);
    }
  };

  const promoteSubagent = async (row: SubagentRow) => {
    try {
      const { thread_id, title } = await api.subagentPromote(row.id);
      subagents = await api.subagentsList();
      openChat({ id: thread_id, title, created_at: Date.now(), updated_at: Date.now(), message_count: 2, folder: null });
      screenRequest.screen = "chat";
      screenRequest.tick += 1;
    } catch (e: unknown) {
      subagentsError = errorMessage(e);
    }
  };

  const load = async () => {
    loading = true;
    errorMsg = null;
    errorFix = null;
    try {
      const [f, c, h, cl] = await Promise.all([
        api.fleetGet(),
        api.connectStatus(),
        api.headlessStatus(),
        api.shareClients(),
      ]);
      fleet = f;
      connect = c;
      headless = h;
      clients = cl;
      void loadSubagents();
    } catch (e: unknown) {
      const described = describeError(e);
      errorMsg = described.message;
      errorFix = described.fix;
    } finally {
      loading = false;
    }
  };

  onMount(() => void load());

  const reload = async () => {
    try {
      fleet = await api.fleetGet();
      connect = await api.connectStatus();
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const heatClass = (heat: string) =>
    heat === "critical" ? "text-rose-300 bg-rose-500/10 border-rose-500/30"
    : heat === "hot" ? "text-orange-300 bg-orange-500/10 border-orange-500/30"
    : heat === "warm" ? "text-amber-300 bg-amber-500/10 border-amber-500/30"
    : "text-emerald-300 bg-emerald-500/10 border-emerald-500/30";

  const uptime = (secs: number) => {
    const d = Math.floor(secs / 86400);
    const h = Math.floor((secs % 86400) / 3600);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${Math.floor((secs % 3600) / 60)}m`;
    return `${Math.floor(secs / 60)}m`;
  };

  const doProbe = async (m: FleetMachine) => {
    busy = `probe-${m.id}`;
    notice = null;
    try {
      const updated = await api.fleetMachineProbe(m.id);
      fleet = fleet ? { ...fleet, machines: fleet.machines.map((x) => (x.id === m.id ? updated : x)) } : fleet;
      notice = updated.status === "online" ? `${m.label} answered the SSH probe.` : `${m.label}: ${updated.last_error ?? "unreachable"}`;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const doMetrics = async (m: FleetMachine) => {
    busy = `metrics-${m.id}`;
    try {
      const metrics = await api.fleetMachineMetrics(m.id);
      fleet = fleet ? { ...fleet, machines: fleet.machines.map((x) => (x.id === m.id ? { ...x, metrics } : x)) } : fleet;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const doLaunch = async (m: FleetMachine) => {
    busy = `launch-${m.id}`;
    try {
      const result = await api.fleetMachineLaunch(m.id);
      notice = result.ok
        ? `Launch sent to ${m.label}. ${result.output ? `Output: ${result.output}` : "No output."}`
        : `${m.label} did not launch. ${result.hint ?? result.output}`;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const addMachine = async () => {
    notice = null;
    errorMsg = null;
    try {
      const saved = await api.fleetMachineSave({
        label: mLabel,
        kind: mKind,
        host: mHost,
        port: Number(mPort) || 22,
        user: mUser || undefined,
        launch_command: mLaunch || undefined,
        ephemeral: mKind === "cloud" ? true : undefined,
      });
      fleet = fleet ? { ...fleet, machines: [...fleet.machines, saved] } : fleet;
      mLabel = ""; mHost = ""; mUser = ""; mLaunch = "";
      notice = mKind === "cloud"
        ? `${saved.label} enrolled. Cloud machines are not provisioned here — enroll a machine you already have.`
        : `${saved.label} enrolled. Probe it to check SSH.`;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const removeMachine = async (m: FleetMachine) => {
    try {
      const list = await api.fleetMachineRemove(m.id);
      fleet = fleet ? { ...fleet, machines: list } : fleet;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const addNode = async () => {
    errorMsg = null;
    try {
      const saved = await api.hubNodeSave({ label: nLabel, base_url: nUrl });
      fleet = fleet ? { ...fleet, nodes: [...fleet.nodes, saved] } : fleet;
      nLabel = ""; nUrl = "";
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const proxyNode = async (n: HubNode) => {
    busy = `proxy-${n.id}`;
    try {
      const result = await api.hubProxy(n.id, "/health");
      notice = result.ok
        ? `${n.label} is up (its public /health answered).`
        : `${n.label} did not answer: ${result.error ?? `HTTP ${result.status ?? "?"}`}`;
      await reload();
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const removeNode = async (n: HubNode) => {
    try {
      const list = await api.hubNodeRemove(n.id);
      fleet = fleet ? { ...fleet, nodes: list } : fleet;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const saveAdmission = async (policy: AdmissionPolicy) => {
    try {
      const saved = await api.admissionSet(policy);
      fleet = fleet ? { ...fleet, admission: saved } : fleet;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const addAdmissionHost = async (allowed: boolean) => {
    if (!fleet || !aPattern.trim()) return;
    await saveAdmission({
      ...fleet.admission,
      hosts: [...fleet.admission.hosts, { pattern: aPattern.trim(), allowed, scopes: ["read", "chat"] }],
    });
    aPattern = "";
  };

  const setAdmissionMode = (mode: "open" | "allow-listed") => {
    if (!fleet) return;
    void saveAdmission({ ...fleet.admission, mode });
  };

  const removeAdmissionHost = (index: number) => {
    if (!fleet) return;
    void saveAdmission({ ...fleet.admission, hosts: fleet.admission.hosts.filter((_, j) => j !== index) });
  };

  const publish = async () => {
    busy = "publish";
    try {
      const started = await api.shareStart(true, false);
      setShare(started.status);
      connect = await api.connectStatus();
      notice = connect.reachable ? "Published — the public link answers." : "Published, but the public link did not answer yet. Give the tunnel a moment.";
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const unpublish = async () => {
    busy = "publish";
    try {
      setShare(await api.shareStop());
      connect = await api.connectStatus();
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const issueToken = async () => {
    errorMsg = null;
    issuedToken = null;
    try {
      const days = Number(tDays);
      const expires_at = days > 0 ? Math.floor(Date.now() / 1000) + days * 86400 : null;
      const issued = await api.shareClientIssue({ label: tLabel || "Headless client", kind: "headless", scopes: tScopes, expires_at });
      issuedToken = issued.token;
      issuedLabel = issued.label;
      clients = await api.shareClients();
      tLabel = "";
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const revokeToken = async (c: ShareClient) => {
    try {
      clients = await api.shareClientRevoke(c.id);
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const headlessTokens = $derived(clients.filter((c) => c.kind === "headless"));
</script>

<PageHeader
  title="Fleet"
  description="Every machine this assistant knows: this computer, remote and cloud hosts, and hub nodes."
>
  {#snippet actions()}
    <Button variant="subtle" onclick={() => void load()}>Refresh</Button>
  {/snippet}
</PageHeader>

{#if errorMsg}
  <ErrorBanner message={errorMsg} fix={errorFix ?? undefined} onDismiss={() => { errorMsg = null; errorFix = null; }} />
{/if}
{#if notice}
  <p class="mt-3 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-200" role="status">{notice}</p>
{/if}

{#if loading}
  <p class="mt-6 text-sm text-ink-400">Loading the fleet…</p>
{:else if fleet}
  <!-- This machine -->
  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="This machine">
    <div class="flex items-center gap-2">
      <Icon name="server" class="h-4 w-4 text-ink-400" />
      <h2 class="text-sm font-semibold text-ink-100">This machine</h2>
      <span class={`ml-auto rounded-full border px-2 py-0.5 text-xs ${heatClass(fleet.local.heat)}`}>{fleet.local.heat}</span>
    </div>
    <dl class="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm md:grid-cols-4">
      <div><dt class="text-ink-500">Host</dt><dd class="text-ink-100">{fleet.local.label}</dd></div>
      <div><dt class="text-ink-500">System</dt><dd class="text-ink-100">{fleet.local.platform} · {fleet.local.arch}</dd></div>
      <div><dt class="text-ink-500">CPUs</dt><dd class="text-ink-100">{fleet.local.cpus}</dd></div>
      <div><dt class="text-ink-500">Memory</dt><dd class="text-ink-100">{formatBytes(fleet.local.mem_total - fleet.local.mem_free)} free of {formatBytes(fleet.local.mem_total)}</dd></div>
      <div><dt class="text-ink-500">Uptime</dt><dd class="text-ink-100">{uptime(fleet.local.uptime_secs)}</dd></div>
      <div><dt class="text-ink-500">Load</dt><dd class="text-ink-100">{fleet.local.load1.toFixed(2)} / {fleet.local.load5.toFixed(2)} / {fleet.local.load15.toFixed(2)}</dd></div>
      <div><dt class="text-ink-500">Live threads</dt><dd class="text-ink-100">{fleet.local.threads}</dd></div>
      <div><dt class="text-ink-500">Engine</dt><dd class="text-ink-100">{fleet.local.engine.loaded ? (fleet.local.engine.model ?? "loaded") : "not loaded"}</dd></div>
    </dl>
    <p class="mt-3 text-xs text-ink-500">LocalAide {fleet.local.version} · heat is the hotter of CPU load per core and memory used: cool under half, warm over half, hot over three quarters, critical over 90%.</p>
  </section>

  <!-- Connect -->
  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Running subagents">
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold text-ink-100">Running subagents</h2>
      <Button onclick={() => void loadSubagents()}>Refresh</Button>
    </div>
    <p class="mt-1 text-sm text-ink-400">Live child workers under their parent thread. A finished child can be promoted to a top-level thread — its task and report become a real conversation.</p>
    {#if subagentsError}<p class="mt-2 text-sm text-amber-300">{subagentsError}</p>{/if}
    {#if subagents.length === 0}
      <p class="mt-2 text-sm text-ink-500">No subagents running or finished since the app started. The assistant spawns one when a chat asks it to split work off.</p>
    {:else}
      <ul class="mt-3 space-y-2">
        {#each subagents as row (row.id)}
          <li class="flex flex-wrap items-center gap-2 rounded-lg border border-ink-800 p-3">
            <span class={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${row.status === "running" ? "bg-amber-500/20 text-amber-300" : row.status === "done" ? "bg-green-500/20 text-green-300" : "bg-red-500/20 text-red-300"}`}>{row.status}</span>
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium text-ink-100">{row.title}</span>
              <span class="block truncate text-xs text-ink-500">{row.summary ?? row.task}{row.parent_thread_id ? ` · parent ${row.parent_thread_id.slice(0, 12)}…` : ""}</span>
            </span>
            {#if row.status !== "running"}
              <Button variant="primary" onclick={() => void promoteSubagent(row)}>Promote to thread</Button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Connect">
    <div class="flex items-center gap-2">
      <Icon name="link" class="h-4 w-4 text-ink-400" />
      <h2 class="text-sm font-semibold text-ink-100">Connect</h2>
      <span class="ml-auto text-xs text-ink-500">{connect?.linked ? (connect.reachable ? "linked · reachable" : "linked · not answering yet") : "not linked"}</span>
    </div>
    <p class="mt-2 text-sm text-ink-300">
      GOAT's own Connect is switched off in GOAT itself, so there is nothing to copy. This is LocalAide's equivalent on its own share tunnel + pairing: publish this instance, and the public link is the Connect link.
    </p>
    {#if connect?.url}
      <p class="mt-2 break-all font-mono text-xs text-ink-200">{connect.url}</p>
      <p class="mt-1 text-xs text-ink-500">{connect.requests} {connect.requests === 1 ? "request" : "requests"} since sharing started.</p>
    {/if}
    <div class="mt-3 flex gap-2">
      {#if connect?.linked}
        <Button variant="secondary" disabled={busy === "publish"} onclick={() => void unpublish()}>Unpublish</Button>
        <Button variant="subtle" disabled={busy === "publish"} onclick={() => void reload()}>Check reachability</Button>
      {:else}
        <Button variant="primary" disabled={busy === "publish"} onclick={() => void publish()}>Publish this instance</Button>
      {/if}
    </div>
  </section>

  <!-- Fleet machines -->
  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Machines">
    <div class="flex items-center gap-2">
      <Icon name="computer" class="h-4 w-4 text-ink-400" />
      <h2 class="text-sm font-semibold text-ink-100">Machines</h2>
    </div>
    {#if fleet.machines.length === 0}
      <div class="mt-3"><EmptyState title="No remote machines yet" description="Enroll a machine you can SSH into. A cloud machine is enrolled the same way — LocalAide does not provision cloud machines, it connects to ones you already have." /></div>
    {:else}
      <ul class="mt-3 space-y-3">
        {#each fleet.machines as m (m.id)}
          <li class="rounded-lg border border-ink-800 p-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-medium text-ink-100">{m.label}</span>
              <span class="rounded border border-ink-700 px-1.5 py-0.5 text-xs text-ink-400">{m.kind}{m.ephemeral ? " · disposable" : ""}</span>
              <span class="rounded border border-ink-700 px-1.5 py-0.5 text-xs text-ink-400">{m.status}</span>
              {#if m.metrics}
                <span class={`rounded-full border px-2 py-0.5 text-xs ${heatClass(m.metrics.heat ?? "cool")}`}>{m.metrics.heat ?? "cool"}</span>
              {/if}
              <span class="ml-auto font-mono text-xs text-ink-500">{m.user ? `${m.user}@` : ""}{m.host}:{m.port}</span>
            </div>
            {#if m.last_error}<p class="mt-1 text-xs text-rose-300">{m.last_error}</p>{/if}
            {#if m.metrics}<p class="mt-1 text-xs text-ink-500">Load {m.metrics.load1 ?? "—"} · memory {m.metrics.mem_used_mb ?? "—"} / {m.metrics.mem_total_mb ?? "—"} MB</p>{/if}
            <div class="mt-2 flex flex-wrap gap-2">
              <Button variant="subtle" disabled={busy === `probe-${m.id}`} onclick={() => void doProbe(m)}>Probe</Button>
              <Button variant="subtle" disabled={busy === `metrics-${m.id}`} onclick={() => void doMetrics(m)}>Metrics</Button>
              <Button variant="subtle" disabled={busy === `launch-${m.id}`} onclick={() => void doLaunch(m)}>Launch</Button>
              <Button variant="subtle" onclick={() => void removeMachine(m)}>{m.ephemeral ? "Retire" : "Remove"}</Button>
            </div>
            {#if m.ephemeral}<p class="mt-2 text-xs text-ink-500">Retiring removes the registry entry — it does not destroy the real machine.</p>{/if}
          </li>
        {/each}
      </ul>
    {/if}
    <div class="mt-4 grid gap-2 md:grid-cols-2">
      <label class="text-xs text-ink-400">Name<input bind:value={mLabel} class="field mt-1 w-full" placeholder="hermes-vm" /></label>
      <label class="text-xs text-ink-400">Kind
        <select bind:value={mKind} class="field mt-1 w-full">
          <option value="remote">Remote host (SSH)</option>
          <option value="cloud">Cloud machine (enroll only)</option>
        </select>
      </label>
      <label class="text-xs text-ink-400">Host<input bind:value={mHost} class="field mt-1 w-full" placeholder="192.0.2.10 or host.example.com" /></label>
      <label class="text-xs text-ink-400">Port / user
        <span class="mt-1 flex gap-2">
          <input bind:value={mPort} inputmode="numeric" class="field w-20" placeholder="22" />
          <input bind:value={mUser} class="field flex-1" placeholder="user (optional)" />
        </span>
      </label>
      <label class="text-xs text-ink-400 md:col-span-2">Launch command (runs over SSH; needs LocalAide installed there)
        <input bind:value={mLaunch} class="field mt-1 w-full" placeholder="localaide --headless" />
      </label>
    </div>
    <div class="mt-3"><Button variant="primary" disabled={!mLabel.trim() || !mHost.trim()} onclick={() => void addMachine()}>Enroll machine</Button></div>
    <p class="mt-2 text-xs text-ink-500">Probes and launches use the system <code>ssh</code> binary — no new dependency. First contact records the host key; later contact verifies it.</p>
  </section>

  <!-- Hub nodes -->
  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Hub nodes">
    <div class="flex items-center gap-2">
      <Icon name="plug" class="h-4 w-4 text-ink-400" />
      <h2 class="text-sm font-semibold text-ink-100">Hub nodes</h2>
      <span class="ml-auto text-xs text-ink-500">this computer is the hub</span>
    </div>
    <p class="mt-2 text-sm text-ink-300">Child devices enrolled under this machine, each with its own access scopes. The hub can check a node's public <code>/health</code>; deeper relaying needs the node's pairing token, which this hub does not store.</p>
    {#if fleet.nodes.length === 0}
      <div class="mt-3"><EmptyState title="No child nodes yet" description="Enroll another LocalAide instance by its share URL — the public link shown when it shares." /></div>
    {:else}
      <ul class="mt-3 space-y-3">
        {#each fleet.nodes as n (n.id)}
          <li class="rounded-lg border border-ink-800 p-3">
            <div class="flex flex-wrap items-center gap-2">
              <span class="text-sm font-medium text-ink-100">{n.label}</span>
              <span class="rounded border border-ink-700 px-1.5 py-0.5 text-xs text-ink-400">{n.status}</span>
              <span class="font-mono text-xs text-ink-500">{n.base_url}</span>
              <span class="ml-auto text-xs text-ink-500">scopes: {n.scopes.join(", ")}</span>
            </div>
            {#if n.last_error}<p class="mt-1 text-xs text-rose-300">{n.last_error}</p>{/if}
            <div class="mt-2 flex gap-2">
              <Button variant="subtle" disabled={busy === `proxy-${n.id}`} onclick={() => void proxyNode(n)}>Check node</Button>
              <Button variant="subtle" onclick={() => void removeNode(n)}>Remove</Button>
            </div>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="mt-4 grid gap-2 md:grid-cols-2">
      <label class="text-xs text-ink-400">Name<input bind:value={nLabel} class="field mt-1 w-full" placeholder="phone" /></label>
      <label class="text-xs text-ink-400">Share URL<input bind:value={nUrl} class="field mt-1 w-full" placeholder="https://….trycloudflare.com" /></label>
    </div>
    <div class="mt-3"><Button variant="primary" disabled={!nLabel.trim() || !nUrl.trim()} onclick={() => void addNode()}>Enroll node</Button></div>
  </section>

  <!-- Network admission -->
  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Network access">
    <div class="flex items-center gap-2">
      <Icon name="shield" class="h-4 w-4 text-ink-400" />
      <h2 class="text-sm font-semibold text-ink-100">Network access</h2>
    </div>
    <p class="mt-2 text-sm text-ink-300">Which hosts SSH probes, launches, and node enrollment may touch. In allow-listed mode, a host not on the list is refused.</p>
    <label class="mt-3 block text-xs text-ink-400">Mode
      <select
        class="field mt-1 w-full"
        value={fleet.admission.mode}
        onchange={(e) => setAdmissionMode(e.currentTarget.value as "open" | "allow-listed")}
      >
        <option value="open">Open — any host, unless denied below</option>
        <option value="allow-listed">Allow-listed — only hosts below</option>
      </select>
    </label>
    {#if fleet.admission.hosts.length > 0}
      <ul class="mt-3 space-y-2">
        {#each fleet.admission.hosts as h, i (h.pattern)}
          <li class="flex items-center gap-2 text-sm">
            <span class="font-mono text-xs text-ink-100">{h.pattern}</span>
            <span class="rounded border border-ink-700 px-1.5 py-0.5 text-xs text-ink-400">{h.allowed ? "allowed" : "denied"}</span>
            <span class="text-xs text-ink-500">scopes: {h.scopes.join(", ")}</span>
            <button
              type="button"
              class="ml-auto text-xs text-ink-400 underline"
              onclick={() => removeAdmissionHost(i)}
            >Remove</button>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="mt-3 flex gap-2">
      <input aria-label="Host pattern" bind:value={aPattern} class="field flex-1" placeholder="host.example.com or *.example.com" />
      <Button variant="secondary" disabled={!aPattern.trim()} onclick={() => void addAdmissionHost(true)}>Allow</Button>
      <Button variant="subtle" disabled={!aPattern.trim()} onclick={() => void addAdmissionHost(false)}>Deny</Button>
    </div>
  </section>

  <!-- Headless tokens -->
  <section class="mt-6 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Headless tokens">
    <div class="flex items-center gap-2">
      <Icon name="key" class="h-4 w-4 text-ink-400" />
      <h2 class="text-sm font-semibold text-ink-100">Headless tokens</h2>
      <span class="ml-auto text-xs text-ink-500">{headless?.headless ? "headless is running here" : headless?.locked ? "another headless copy holds the lock" : "not running headless"}</span>
    </div>
    <p class="mt-2 text-sm text-ink-300">
      Scoped bearer tokens for headless and remote clients — the headless auth control plane. Run <code>localaide --headless</code> to start the backend with no window; a token authorizes its share API. Only the token's hash is stored; the token itself is shown once, below.
    </p>
    {#if issuedToken}
      <div class="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
        <p class="text-sm font-medium text-amber-200">Token for “{issuedLabel}” — copy it now, it will not be shown again.</p>
        <p class="mt-1 break-all font-mono text-xs text-amber-100">{issuedToken}</p>
        <div class="mt-2"><Button variant="subtle" onclick={() => { issuedToken = null; issuedLabel = null; }}>I saved it</Button></div>
      </div>
    {/if}
    {#if headlessTokens.length > 0}
      <ul class="mt-3 space-y-2">
        {#each headlessTokens as c (c.id)}
          <li class="flex flex-wrap items-center gap-2 text-sm">
            <span class="text-ink-100">{c.label}</span>
            <span class="rounded border border-ink-700 px-1.5 py-0.5 text-xs text-ink-400">{c.revoked ? "revoked" : `scopes: ${c.scopes.join(", ")}`}</span>
            <span class="text-xs text-ink-500">{c.expires_at ? `expires ${new Date(c.expires_at * 1000).toLocaleDateString()}` : "no expiry"}</span>
            {#if !c.revoked}
              <button type="button" class="ml-auto text-xs text-ink-400 underline" onclick={() => void revokeToken(c)}>Revoke</button>
            {/if}
          </li>
        {/each}
      </ul>
    {/if}
    <div class="mt-4 grid gap-2 md:grid-cols-3">
      <label class="text-xs text-ink-400">Label<input bind:value={tLabel} class="field mt-1 w-full" placeholder="CI runner" /></label>
      <fieldset class="text-xs text-ink-400">
        <legend>Scopes</legend>
        <span class="mt-1 flex flex-wrap gap-2">
          {#each SCOPES as s (s)}
            <label class="flex items-center gap-1 text-ink-200">
              <input type="checkbox" checked={tScopes.includes(s)} onchange={(e) => { tScopes = e.currentTarget.checked ? [...tScopes, s] : tScopes.filter((x) => x !== s); }} />
              {SCOPE_HINT[s]}
            </label>
          {/each}
        </span>
      </fieldset>
      <label class="text-xs text-ink-400">Expires
        <select bind:value={tDays} class="field mt-1 w-full">
          <option value="7">in 7 days</option>
          <option value="30">in 30 days</option>
          <option value="90">in 90 days</option>
          <option value="0">never</option>
        </select>
      </label>
    </div>
    <div class="mt-3"><Button variant="primary" disabled={tScopes.length === 0} onclick={() => void issueToken()}>Issue headless token</Button></div>
    <p class="mt-2 text-xs text-ink-500">Machine nonce {headless?.nonce.slice(0, 8) ?? "—"}… identifies this machine to remote clients.</p>
  </section>
{/if}

<style>
  .field {
    border-radius: 0.5rem;
    border: 1px solid var(--color-ink-700, #3a3a3a);
    background: transparent;
    padding: 0.4rem 0.6rem;
    font-size: 0.875rem;
    color: var(--color-ink-100, #f0ede8);
  }
  .field:focus {
    outline: 2px solid var(--color-ember-500, #e07840);
    outline-offset: 1px;
  }
</style>
