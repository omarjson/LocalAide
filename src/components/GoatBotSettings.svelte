<script lang="ts">
  // Settings → GoatBot: the standing bot's model, status and alerts. The
  // bot itself lives on the Bots screen (slice 6) and reads these settings.
  import { onMount } from "svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import StatusBadge from "./StatusBadge.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type { GoatBotSettings } from "../lib/api/bindings";

  let settings = $state<GoatBotSettings | null>(null);
  let models = $state<{ id: string; name: string }[]>([]);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);

  onMount(async () => {
    try {
      settings = await api.getGoatBot();
    } catch (e: unknown) {
      error = errorMessage(e);
    }
    try {
      models = (await api.listModels())
        .filter((m) => m.kind === "chat" || m.kind === "code")
        .map((m) => ({ id: m.id, name: m.name || m.id }));
    } catch {
      models = [];
    }
  });

  const save = async (patch: Partial<GoatBotSettings>) => {
    busy = true;
    error = null;
    try {
      settings = await api.setGoatBot(patch);
      notice = "GoatBot settings saved.";
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">GoatBot</h2>
  <p class="mt-1 text-sm text-ink-400">The standing bot that watches your work and speaks up when something needs you. The bot itself — roster, chat, memory and tasks — lives on the <button type="button" class="underline decoration-ink-600 underline-offset-2" onclick={() => { screenRequest.screen = "bots"; screenRequest.tick += 1; }}>Bots screen</button>.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  <div class="mt-6" id="setting-goatbot">
    {#if !settings}
      <div class="skeleton h-24"></div>
    {:else}
      {@const s = settings}
      <SettingsGroup>
        <SettingsRow icon="bot" title="GoatBot" description="The bot itself arrives with the next slice. These settings are stored now so it can read them on day one.">
          {#snippet control()}
            <span class="flex items-center gap-2">
              <StatusBadge label={s.enabled ? "Will start" : "Off"} tone={s.enabled ? "ok" : "idle"} dot={s.enabled} />
              <Switch checked={s.enabled} label="GoatBot" disabled={busy} onchange={(on) => void save({ enabled: on })} />
            </span>
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="models" title="Bot model" description="The model the bot thinks with. Empty means it uses the chat model." class="border-t border-ink-800">
          {#snippet control()}
            <select
              aria-label="Bot model"
              class="h-9 max-w-64 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge"
              disabled={busy}
              value={s.model ?? ""}
              onchange={(e) => void save({ model: e.currentTarget.value || null })}
            >
              <option value="">Chat model</option>
              {#each models as model (model.id)}
                <option value={model.id}>{model.name}</option>
              {/each}
            </select>
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="chat" title="Status message" description="What the bot says it is doing, shown wherever its status appears." class="border-t border-ink-800">
          {#snippet control()}
            <input
              aria-label="Bot status message"
              class="h-9 w-64 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge"
              placeholder="Watching your work"
              maxlength={140}
              disabled={busy}
              value={s.status_message}
              onchange={(e) => void save({ status_message: e.currentTarget.value })}
            />
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="bell" title="Alert on mention" description="Tell you when the bot is mentioned or asked something directly." class="border-t border-ink-800">
          {#snippet control()}
            <Switch checked={s.alert_on_mention} label="Alert on mention" disabled={busy} onchange={(on) => void save({ alert_on_mention: on })} />
          {/snippet}
        </SettingsRow>
        <SettingsRow icon="alert" title="Alert on error" description="Tell you when the bot hits an error instead of failing quietly." class="border-t border-ink-800">
          {#snippet control()}
            <Switch checked={s.alert_on_error} label="Alert on error" disabled={busy} onchange={(on) => void save({ alert_on_error: on })} />
          {/snippet}
        </SettingsRow>
      </SettingsGroup>
    {/if}
  </div>
</div>
