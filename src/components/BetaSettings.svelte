<script lang="ts">
  // Settings → Beta: features that are still settling in. The redesign
  // switch already lives in General → Appearance; the three rows here are
  // the ones GOAT's Beta panel carries that LocalAide was missing.
  import { onMount } from "svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { beta, loadBeta, saveBeta } from "../lib/beta.svelte";
  import { TOOL_CALL_VISIBILITIES } from "../lib/betaSettings";
  import type { ToolCallVisibility } from "../lib/api/bindings";

  let error = $state<string | null>(null);
  let busy = $state(false);

  onMount(() => {
    // App.svelte loads beta at startup; this is the fallback if the page
    // opens before that finished.
    if (!beta.loaded) void loadBeta();
  });

  const set = async (patch: Parameters<typeof saveBeta>[0]) => {
    busy = true;
    error = null;
    try {
      await saveBeta(patch);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const setVisibility = (value: string) => {
    if (value === "showAll" || value === "hideSuccessful" || value === "hideAll" || value === "zen") {
      void set({ tool_call_visibility: value as ToolCallVisibility });
    }
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Beta</h2>
  <p class="mt-1 text-sm text-ink-400">Features that are still settling in. Each can be turned off here. The new-design switch lives in General → Appearance.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}

  <div class="mt-6" id="setting-working-shelf">
    <SettingsGroup>
      <SettingsRow icon="layers" title="Working shelf" description="Order active threads by when each last came back to you. Running work stays in Priority at the top of the sidebar.">
        {#snippet control()}
          <Switch checked={beta.settings.working_shelf} label="Working shelf" disabled={busy} onchange={(on) => void set({ working_shelf: on })} />
        {/snippet}
      </SettingsRow>
      <SettingsRow icon="eye" title="Tool-call visibility" description="How much of an agent's tool calls the transcript shows. Approvals, questions and errors always show." class="border-t border-ink-800">
        {#snippet control()}
          <select
            aria-label="Tool-call visibility"
            class="h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge"
            disabled={busy}
            value={beta.settings.tool_call_visibility}
            onchange={(e) => setVisibility(e.currentTarget.value)}
          >
            {#each TOOL_CALL_VISIBILITIES as option (option.value)}
              <option value={option.value} title={option.hint}>{option.label}</option>
            {/each}
          </select>
        {/snippet}
      </SettingsRow>
      <SettingsRow icon="users" title="Guest links" description="Share a thread with a guest who watches it live in their browser and sends messages you approve. Turning this off disables every guest link." class="border-t border-ink-800">
        {#snippet control()}
          <Switch checked={beta.settings.guest_links_enabled} label="Guest links" disabled={busy} onchange={(on) => void set({ guest_links_enabled: on })} />
        {/snippet}
      </SettingsRow>
    </SettingsGroup>
    <p class="mt-3 text-sm text-ink-400">Guest links themselves arrive with the sharing work in the next slice — this switch is the flag that work will honor, so turning it on now means nothing is shared until then.</p>
  </div>
</div>
