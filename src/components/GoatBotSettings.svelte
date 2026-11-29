<script lang="ts">
  // Settings → GoatBot: the standing bot's model, status and alerts. The
  // bot itself lives on the Bots screen (slice 6) and reads these settings.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import StatusBadge from "./StatusBadge.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type { GoatBotSettings, SlackBinding } from "../lib/api/bindings";

  let settings = $state<GoatBotSettings | null>(null);
  let models = $state<{ id: string; name: string }[]>([]);
  let bots = $state<{ id: string; name: string }[]>([]);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);
  let showSlackForm = $state(false);
  let slackChannelId = $state("");
  let slackChannelName = $state("");
  let slackBotId = $state("");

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
    try {
      const state = await api.botsList();
      bots = state.bots.filter((b) => !b.deleted).map((b) => ({ id: b.id, name: b.name }));
      if (!slackBotId && bots.length > 0) slackBotId = bots[0].id;
    } catch {
      bots = [];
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

  const saveBindings = async (bindings: SlackBinding[]) => {
    await save({ slack_bindings: bindings });
  };

  const addBinding = async () => {
    if (!settings || !slackChannelId.trim() || !slackBotId) return;
    const binding: SlackBinding = {
      id: `slack_${Date.now().toString(36)}`,
      channel_id: slackChannelId.trim(),
      channel_name: slackChannelName.trim() || null,
      bot_id: slackBotId,
      enabled: true,
      live: false,
    };
    await saveBindings([...(settings.slack_bindings ?? []), binding]);
    showSlackForm = false;
    slackChannelId = "";
    slackChannelName = "";
  };

  const removeBinding = async (id: string) => {
    if (!settings) return;
    await saveBindings((settings.slack_bindings ?? []).filter((b) => b.id !== id));
  };

  const toggleBinding = async (id: string, enabled: boolean) => {
    if (!settings) return;
    await saveBindings((settings.slack_bindings ?? []).map((b) => (b.id === id ? { ...b, enabled } : b)));
  };

  const botName = (id: string) => bots.find((b) => b.id === id)?.name ?? id;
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
        <SettingsRow icon="bot" title="GoatBot" description="The standing bot. Its roster, chat, memory and tasks live on the Bots screen.">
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

      <h3 class="mb-2 mt-7 text-[15px] font-semibold text-ink-50">Slack bindings</h3>
      <p class="mb-3 text-sm leading-6 text-ink-400">Which Slack channels each bot answers in. The bindings are stored, but no message goes to Slack yet — live delivery needs a Slack app and a bot token, and there is none wired in. Until then every binding shows as not live, and nothing is sent.</p>
      {#if (s.slack_bindings ?? []).length === 0 && !showSlackForm}
        <div class="rounded-lg border border-dashed border-ink-700 p-6 text-center">
          <p class="text-sm text-ink-300">No Slack channels bound yet.</p>
          <Button variant="primary" class="mt-4" disabled={bots.length === 0} onclick={() => (showSlackForm = true)}>{bots.length === 0 ? "Add a bot first" : "Bind a channel"}</Button>
        </div>
      {:else}
        {#if (s.slack_bindings ?? []).length > 0}
          <SettingsGroup>
            {#each s.slack_bindings ?? [] as binding (binding.id)}
              <SettingsRow icon="chat" title={binding.channel_name ? `#${binding.channel_name}` : binding.channel_id} description={`Bot: ${botName(binding.bot_id)} · Channel ${binding.channel_id}`}>
                {#snippet control()}
                  <span class="flex items-center gap-2">
                    <StatusBadge label="Not live — needs a Slack bot token" tone="idle" />
                    <Switch checked={binding.enabled} label={`Enable ${binding.channel_id}`} disabled={busy} onchange={(on) => void toggleBinding(binding.id, on)} />
                    <Button variant="danger" disabled={busy} onclick={() => void removeBinding(binding.id)}>Remove</Button>
                  </span>
                {/snippet}
              </SettingsRow>
            {/each}
          </SettingsGroup>
        {/if}
        {#if !showSlackForm}
          <Button variant="secondary" class="mt-3" disabled={bots.length === 0} onclick={() => (showSlackForm = true)}>Bind a channel</Button>
        {/if}
      {/if}
      {#if showSlackForm}
        <div class="mt-4 rounded-lg border border-ink-700 bg-ink-900 p-4">
          <div class="grid gap-3 sm:grid-cols-2">
            <label class="text-sm text-ink-400">Channel id
              <input bind:value={slackChannelId} placeholder="C0123456789" class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 font-mono text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
            </label>
            <label class="text-sm text-ink-400">Channel name (optional)
              <input bind:value={slackChannelName} placeholder="general" class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
            </label>
            <label class="text-sm text-ink-400 sm:col-span-2">Bot
              <select bind:value={slackBotId} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
                {#each bots as bot (bot.id)}<option value={bot.id}>{bot.name}</option>{/each}
              </select>
            </label>
          </div>
          <div class="mt-4 flex flex-wrap justify-end gap-2">
            <Button variant="subtle" onclick={() => (showSlackForm = false)}>Cancel</Button>
            <Button variant="primary" disabled={busy || !slackChannelId.trim() || !slackBotId} onclick={() => void addBinding()}>Bind channel</Button>
          </div>
        </div>
      {/if}
    {/if}
  </div>
</div>
