<script lang="ts">
  // Settings → Coding agents (slice 5): the 11 coding-agent provider
  // drivers plus the generic ACP registry. Every driver is plumbing only —
  // detection of its CLI on PATH, a version/ACP-handshake probe, auth-status
  // reporting — and each one reports itself inert until its CLI and account
  // exist. Nothing here starts a session: a detected driver has no chat
  // backend yet, so it never appears as a pickable model, only as a driver
  // with its status. OpenCode is the one exception and already exists: it
  // talks to an external `opencode serve` (Settings → Integrations).
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { requestSettings } from "../lib/nav.svelte";
  import { moduleOn } from "../lib/dev.svelte";
  import type { AcpAgent, DriverStatus } from "../lib/api/bindings";

  let drivers = $state<DriverStatus[] | null>(null);
  let agents = $state<AcpAgent[]>([]);
  let error = $state<string | null>(null);
  let busy = $state<string | null>(null);
  let showForm = $state(false);
  let aLabel = $state("");
  let aCommand = $state("");
  let aArgs = $state("");
  let aModels = $state("");

  onMount(async () => {
    try {
      const [d, a] = await Promise.all([api.driversStatus(), api.acpAgents()]);
      drivers = d;
      agents = a;
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  });

  const recheck = async (id: string) => {
    busy = id;
    try {
      const updated = await api.driverProbe(id);
      if (updated && drivers) drivers = drivers.map((d) => (d.id === id ? updated : d));
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const statusLabel = (d: DriverStatus) => {
    if (d.id === "acp-registry") return agents.length > 0 ? `${agents.length} registered` : "none registered";
    if (!d.available) return "Not installed";
    if (d.auth_status === "signed-in") return "Detected · signed in";
    if (d.auth_status === "not-signed-in") return "Detected · not signed in";
    return "Detected";
  };

  const addAgent = async () => {
    error = null;
    try {
      const saved = await api.acpAgentSave({
        label: aLabel,
        command: aCommand,
        args: aArgs.split(/\s+/).map((s) => s.trim()).filter(Boolean),
        models: aModels.split(",").map((s) => s.trim()).filter(Boolean),
      });
      agents = [...agents, saved];
      aLabel = ""; aCommand = ""; aArgs = ""; aModels = "";
      showForm = false;
      // The registry driver reports itself from the registered agents.
      drivers = await api.driversStatus(true);
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  };

  const removeAgent = async (a: AcpAgent) => {
    try {
      agents = await api.acpAgentRemove(a.id);
      drivers = await api.driversStatus(true);
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  };
</script>

<h2 class="text-xl font-semibold text-ink-50">Coding agents</h2>
<p class="mt-1 text-sm text-ink-400">Drivers for coding agents — Claude Code, Codex, Cursor, Pi, Grok, Muse, FX, Devin, Antigravity, and any ACP agent you register. Detection only: a driver with no CLI or account reports itself unavailable, never working.</p>
<SettingsGroup>
  {#if error}
    <ErrorBanner message={error} onDismiss={() => { error = null; }} />
  {/if}
  {#if !drivers}
    <p class="text-sm text-ink-400">Checking for coding-agent CLIs…</p>
  {:else}
    {#each drivers as d (d.id)}
      <SettingsRow
        id={`driver-${d.id}`}
        title={`${d.label} — ${statusLabel(d)}`}
        description={d.available ? (d.auth_status === "not-signed-in" ? `Detected${d.version ? ` (${d.version})` : ""} — not signed in. ${d.auth}` : `${d.protocol}${d.version ? ` · ${d.version}` : ""}`) : (d.reason ?? "Not available.")}
      >
        {#snippet control()}
          <Button variant="subtle" disabled={busy === d.id} onclick={() => void recheck(d.id)}>Recheck</Button>
        {/snippet}
      </SettingsRow>
    {/each}
    <p class="mt-2 text-xs text-ink-500">
      Detected drivers are not pickable models yet — they have no chat backend in this build, so the model picker lists them with their status instead.{#if moduleOn("opencode")} OpenCode already works through an external server: link it in Settings → Integrations.{/if}
    </p>
    {#if moduleOn("opencode")}
      <p class="mt-1 text-xs text-ink-500">
        <button type="button" class="underline" onclick={() => requestSettings("integrations")}>Open Integrations</button>
        to see the OpenCode link.
      </p>
    {/if}
  {/if}
</SettingsGroup>

<h2 class="mt-6 text-xl font-semibold text-ink-50">Custom ACP agents</h2>
<p class="mt-1 text-sm text-ink-400">User-registered ACP agents: any program that speaks ACP (JSON-RPC over stdio), with its own models. The command is one program name or path — no shell pipelines.</p>
<SettingsGroup>
  {#if agents.length === 0}
    <p class="text-sm text-ink-400">No custom ACP agents registered yet.</p>
  {:else}
    <ul class="space-y-2">
      {#each agents as a (a.id)}
        <li class="flex flex-wrap items-center gap-2 rounded-lg border border-ink-800 p-3 text-sm">
          <span class="font-medium text-ink-100">{a.label}</span>
          <span class="font-mono text-xs text-ink-400">{a.command}{a.args.length > 0 ? ` ${a.args.join(" ")}` : ""}</span>
          {#if a.models.length > 0}<span class="text-xs text-ink-500">models: {a.models.join(", ")}</span>{/if}
          <button type="button" class="ml-auto text-xs text-ink-400 underline" onclick={() => void removeAgent(a)}>Remove</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if showForm}
    <div class="mt-3 grid gap-2">
      <label class="text-xs text-ink-400">Name<input bind:value={aLabel} class="field mt-1 w-full" placeholder="My agent" /></label>
      <label class="text-xs text-ink-400">Command<input bind:value={aCommand} class="field mt-1 w-full" placeholder="my-agent" /></label>
      <label class="text-xs text-ink-400">Arguments (space-separated)<input bind:value={aArgs} class="field mt-1 w-full" placeholder="--stdio" /></label>
      <label class="text-xs text-ink-400">Models (comma-separated, optional)<input bind:value={aModels} class="field mt-1 w-full" placeholder="my-model" /></label>
      <div class="flex gap-2">
        <Button variant="primary" disabled={!aLabel.trim() || !aCommand.trim()} onclick={() => void addAgent()}>Register agent</Button>
        <Button variant="subtle" onclick={() => { showForm = false; }}>Cancel</Button>
      </div>
    </div>
  {:else}
    <div class="mt-3"><Button variant="secondary" onclick={() => { showForm = true; }}>Register a custom ACP agent</Button></div>
  {/if}
</SettingsGroup>

<style>
  .field {
    border-radius: 0.5rem;
    border: 1px solid var(--color-ink-700, #3a3a3a);
    background: transparent;
    padding: 0.4rem 0.6rem;
    font-size: 0.875rem;
    color: var(--color-ink-100, #f0ede8);
  }
</style>
