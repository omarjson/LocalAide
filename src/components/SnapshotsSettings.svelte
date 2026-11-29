<script lang="ts">
  // Settings → Snapshots: capture the screen (or a window) and attach it
  // to the current chat. The capture bridge is real — desktopCapturer in
  // the main process — and the global shortcut captures even when the app
  // is in the background. On macOS the first capture asks for Screen
  // Recording permission; without it the capture comes back empty.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import Switch from "./Switch.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import { pendingSnapshot, setPendingSnapshot } from "../lib/snapshots.svelte";
  import type { SnapshotSettings, SnapshotSource } from "../lib/api/bindings";

  let settings = $state<SnapshotSettings | null>(null);
  let sources = $state<SnapshotSource[]>([]);
  let selectedSource = $state<string>("screen");
  let shortcutInput = $state("");
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);
  let capturing = $state(false);

  onMount(async () => {
    try {
      settings = await api.getSnapshotSettings();
      shortcutInput = settings.shortcut;
    } catch (e: unknown) {
      error = errorMessage(e);
    }
    try {
      sources = await api.snapshotSources();
    } catch {
      sources = [];
    }
  });

  const saveSettings = async (patch: Partial<SnapshotSettings>) => {
    busy = true;
    error = null;
    try {
      settings = await api.setSnapshotSettings(patch);
      if (patch.shortcut !== undefined) shortcutInput = settings.shortcut;
      notice = "Snapshot settings saved.";
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const capture = async () => {
    capturing = true;
    error = null;
    notice = null;
    try {
      const shot = await api.captureSnapshot(selectedSource === "screen" ? null : selectedSource);
      setPendingSnapshot(shot);
      notice = `Captured “${shot.source_name}”. It is waiting on the current chat — open a chat and it joins the composer.`;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      capturing = false;
    }
  };

  const openChat = () => {
    screenRequest.screen = "chat";
    screenRequest.tick += 1;
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Snapshots</h2>
  <p class="mt-1 text-sm text-ink-400">Capture the screen and attach it to a chat, so the model can see what you see.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  <div class="mt-6" id="setting-snapshots">
    <SettingsGroup>
      <SettingsRow icon="camera" title="Snapshots" description="The capture bridge and the global shortcut. Off stops the shortcut; the button below still works.">
        {#snippet control()}
          <Switch checked={settings?.enabled ?? true} label="Snapshots" disabled={busy || !settings} onchange={(on) => void saveSettings({ enabled: on })} />
        {/snippet}
      </SettingsRow>
      <SettingsRow icon="key" title="Capture shortcut" description="Works even when LocalAide is in the background. The capture attaches to the current chat." class="border-t border-ink-800">
        {#snippet control()}
          <input
            aria-label="Capture shortcut"
            bind:value={shortcutInput}
            disabled={busy || !settings}
            class="h-9 w-56 rounded-md border border-ink-700 bg-ink-950 px-3 font-mono text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge"
            onchange={() => void saveSettings({ shortcut: shortcutInput.trim() })}
          />
        {/snippet}
      </SettingsRow>
    </SettingsGroup>
  </div>

  <h3 class="mb-2 mt-7 text-[15px] font-semibold text-ink-50">Capture now</h3>
  <div class="rounded-lg border border-ink-700 bg-ink-900 p-4">
    <div class="flex flex-wrap items-center gap-3">
      <select
        aria-label="What to capture"
        bind:value={selectedSource}
        class="h-10 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge"
      >
        <option value="screen">Primary screen</option>
        {#each sources as source (source.id)}
          <option value={source.id}>{source.name}</option>
        {/each}
      </select>
      <Button variant="primary" disabled={capturing} onclick={() => void capture()}>{capturing ? "Capturing…" : "Capture"}</Button>
      {#if pendingSnapshot.current}
        <Button variant="secondary" onclick={openChat}>Open chat to attach</Button>
      {/if}
    </div>
    {#if sources.length > 0}
      <div class="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {#each sources.slice(0, 6) as source (source.id)}
          <button type="button" onclick={() => (selectedSource = source.id)} class={`overflow-hidden rounded-md border text-left ${selectedSource === source.id ? "border-ember-500/60" : "border-ink-800"}`} title={source.name}>
            <img src={source.thumbnail} alt="" class="aspect-video w-full object-cover" />
            <span class="block truncate px-2 py-1 text-xs text-ink-300">{source.name}</span>
          </button>
        {/each}
      </div>
    {/if}
    <p class="mt-3 text-sm text-ink-400">The capture is a still image, never a recording, and it stays on this computer until you send it in a chat.</p>
  </div>
</div>
