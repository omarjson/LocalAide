<script lang="ts">
  // Onboarding choices: what the welcome flow asks about privacy. There is
  // no telemetry to consent to — LocalAide sends no analytics or crash
  // reports — so the consent record says exactly that. Memory is local-only
  // by design; the choice is whether memories are kept at all. There is no
  // ChatGPT or Codex import path yet, and this page says so instead of
  // offering a button that goes nowhere.
  import { onMount } from "svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import type { OnboardingChoices } from "../lib/api/bindings";

  let choices = $state<OnboardingChoices | null>(null);
  let error = $state<string | null>(null);
  let busy = $state(false);

  onMount(async () => {
    try {
      choices = await api.getOnboarding();
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  });

  const save = async (patch: Partial<OnboardingChoices>) => {
    busy = true;
    error = null;
    try {
      choices = await api.setOnboarding(patch);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };
</script>

<div id="setting-onboarding-choices">
  {#if error}<div class="mb-3"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if !choices}
    <div class="skeleton h-24"></div>
  {:else}
    {@const c = choices}
    <SettingsGroup>
      <SettingsRow icon="shield" title="No telemetry" description="LocalAide collects no analytics, no crash reports, nothing. This record just notes that you have seen that fact.">
        {#snippet control()}
          <Switch
            checked={c.telemetry_consent === "acknowledged"}
            label="I understand LocalAide collects no telemetry"
            disabled={busy}
            onchange={(on) => void save({ telemetry_consent: on ? "acknowledged" : null })}
          />
        {/snippet}
      </SettingsRow>
      <SettingsRow icon="memory" title="Memory" description="Notes LocalAide keeps about you stay on this computer either way. Off means it stops keeping new ones." class="border-t border-ink-800">
        {#snippet control()}
          <select
            aria-label="Memory sharing"
            class="h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge"
            disabled={busy}
            value={c.memory_sharing}
            onchange={(e) => {
              const value = e.currentTarget.value;
              if (value === "local-only" || value === "off") void save({ memory_sharing: value });
            }}
          >
            <option value="local-only">Keep memories, on this computer</option>
            <option value="off">Don't keep memories</option>
          </select>
        {/snippet}
      </SettingsRow>
    </SettingsGroup>
    <p class="mt-3 text-sm text-ink-400">There is no ChatGPT or Codex import yet — memory import arrives with the next slice, and until then nothing leaves this computer to fetch it.</p>
  {/if}
</div>
