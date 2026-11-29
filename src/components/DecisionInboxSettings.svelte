<script lang="ts">
  // Settings → Decision inbox: routing and notification prefs for the
  // agent's questions (recommendation + deadline). The inbox itself lives
  // on the Decision inbox screen, and reads exactly these prefs.
  import { onMount } from "svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type { DecisionInboxSettings } from "../lib/api/bindings";

  let settings = $state<DecisionInboxSettings | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);

  onMount(async () => {
    try {
      settings = await api.getDecisionInbox();
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  });

  const save = async (patch: Partial<DecisionInboxSettings>) => {
    busy = true;
    error = null;
    try {
      settings = await api.setDecisionInbox(patch);
      notice = "Decision inbox prefs saved.";
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Decision inbox</h2>
  <p class="mt-1 text-sm text-ink-400">Where the agent's questions go, and when they may interrupt you. The inbox itself lives on the <button type="button" class="underline decoration-ink-600 underline-offset-2" onclick={() => { screenRequest.screen = "decisions"; screenRequest.tick += 1; }}>Decision inbox screen</button>, and reads these prefs.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  <div class="mt-6" id="setting-decision-inbox">
    {#if !settings}
      <div class="skeleton h-24"></div>
    {:else}
      {@const s = settings}
      <SettingsGroup>
        <SettingsRow icon="inbox" title="Route decisions to" description="Ask in the chat thread, or collect them as notifications to answer later.">
          {#snippet control()}
            <select
              aria-label="Route decisions to"
              class="h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge"
              disabled={busy}
              value={s.route_to}
              onchange={(e) => {
                const value = e.currentTarget.value;
                if (value === "chat" || value === "notifications") void save({ route_to: value });
              }}
            >
              <option value="chat">In the chat</option>
              <option value="notifications">Notifications</option>
            </select>
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="help" title="Notify on new questions" description="Tell you when the agent asks something that needs your call." class="border-t border-ink-800">
          {#snippet control()}
            <Switch checked={s.notify_on_question} label="Notify on new questions" disabled={busy} onchange={(on) => void save({ notify_on_question: on })} />
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="clock" title="Notify on deadlines" description="Tell you when a decision is about to run out of time." class="border-t border-ink-800">
          {#snippet control()}
            <Switch checked={s.notify_on_deadline} label="Notify on deadlines" disabled={busy} onchange={(on) => void save({ notify_on_deadline: on })} />
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="bell" title="Quiet hours" description="Hold decision notifications between the times below; the questions still wait in the inbox." class="border-t border-ink-800">
          {#snippet control()}
            <Switch checked={s.quiet_hours} label="Quiet hours" disabled={busy} onchange={(on) => void save({ quiet_hours: on })} />
          {/snippet}
        </SettingsRow>
      </SettingsGroup>
      {#if s.quiet_hours}
        <div class="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 p-4 text-sm text-ink-300">
          <label class="flex items-center gap-2">From
            <input type="time" aria-label="Quiet hours start" class="h-9 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100 outline-none focus:border-edge" disabled={busy} value={s.quiet_start} onchange={(e) => void save({ quiet_start: e.currentTarget.value })} />
          </label>
          <label class="flex items-center gap-2">To
            <input type="time" aria-label="Quiet hours end" class="h-9 rounded-md border border-ink-700 bg-ink-950 px-2 text-sm text-ink-100 outline-none focus:border-edge" disabled={busy} value={s.quiet_end} onchange={(e) => void save({ quiet_end: e.currentTarget.value })} />
          </label>
        </div>
      {/if}
    {/if}
  </div>
</div>
