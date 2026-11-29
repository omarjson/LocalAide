<script lang="ts">
  // Settings → Scheduled tasks: the prompts that run on a schedule. This
  // is a settings surface over the existing automations backend — the
  // Automations screen is the full editor (create, edit the prompt and
  // the schedule); here you see what is scheduled, switch it on or off,
  // run it now, or remove it. One backend, two doors into it.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type { Automation, AutomationsState } from "../lib/api/bindings";

  let autoState = $state<AutomationsState | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state<string | null>(null);

  const load = async () => {
    try {
      autoState = await api.automationsList();
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  };

  onMount(() => void load());

  const scheduleText = (a: Automation): string => {
    if (a.kind === "daily") return `Daily at ${String(a.hour).padStart(2, "0")}:${String(a.minute).padStart(2, "0")}`;
    if (a.kind === "hourly") return `Hourly at :${String(a.minute).padStart(2, "0")}`;
    if (a.kind === "every") return `Every ${a.interval_minutes} minutes`;
    return a.kind;
  };

  const lastRun = (a: Automation): string => {
    const run = autoState?.runs.find((r) => r.automation_id === a.id);
    if (a.last_run_at) return new Date(a.last_run_at * 1000).toLocaleString();
    return run ? new Date(run.at * 1000).toLocaleString() : "Never run";
  };

  const toggle = async (a: Automation, on: boolean) => {
    busy = a.id;
    error = null;
    try {
      autoState = await api.automationsSave({ ...a, enabled: on });
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const runNow = async (a: Automation) => {
    busy = a.id;
    error = null;
    try {
      await api.automationsRunNow(a.id);
      notice = `“${a.name}” is running now.`;
      await load();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const remove = async (a: Automation) => {
    busy = a.id;
    error = null;
    try {
      autoState = await api.automationsDelete(a.id);
      notice = `“${a.name}” was removed.`;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = null;
    }
  };

  const openAutomations = () => {
    screenRequest.screen = "automations";
    screenRequest.tick += 1;
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Scheduled tasks</h2>
  <p class="mt-1 text-sm text-ink-400">Prompts that run on a schedule. Create and edit them on the Automations screen — this page switches them on or off and runs them now.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  <div class="mt-6" id="setting-scheduled-tasks">
    {#if !autoState}
      <div class="skeleton h-24"></div>
    {:else if autoState.automations.length === 0}
      <div class="rounded-lg border border-dashed border-ink-700 p-6 text-center">
        <p class="text-sm text-ink-300">No scheduled tasks yet.</p>
        <Button variant="primary" class="mt-4" onclick={openAutomations}>Create one in Automations</Button>
      </div>
    {:else}
      <div class="space-y-2">
        {#each autoState.automations as automation (automation.id)}
          <div class="flex flex-wrap items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 p-3.5">
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-semibold text-ink-100">{automation.name}</div>
              <div class="mt-0.5 text-xs text-ink-500">{scheduleText(automation)} · Last run: {lastRun(automation)}</div>
              <div class="mt-1 line-clamp-2 text-sm text-ink-400">{automation.prompt}</div>
            </div>
            <div class="flex items-center gap-2">
              <Switch checked={automation.enabled} label={`Run ${automation.name}`} disabled={busy === automation.id} onchange={(on) => void toggle(automation, on)} />
              <Button variant="secondary" disabled={busy === automation.id} onclick={() => void runNow(automation)}>Run now</Button>
              <Button variant="danger" disabled={busy === automation.id} onclick={() => void remove(automation)}>Delete</Button>
            </div>
          </div>
        {/each}
      </div>
      <div class="mt-4 flex justify-end">
        <Button variant="secondary" onclick={openAutomations}>Open Automations</Button>
      </div>
    {/if}
  </div>
</div>
