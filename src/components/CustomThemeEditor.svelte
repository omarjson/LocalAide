<script lang="ts">
  // Custom themes: create, edit, delete and import themes beyond Dark /
  // Light / System. A theme is a base plus four colors; applying one sets
  // CSS variables over the base. Import and export are plain JSON files.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { applyThemeId, currentThemeId } from "../lib/theme";
  import {
    blankCustomTheme,
    isHexColor,
    parseCustomThemesImport,
    validateCustomTheme,
  } from "../lib/customThemes";
  import type { CustomTheme } from "../lib/api/bindings";

  let { onThemeApplied }: { onThemeApplied?: (themeId: string) => void } = $props();

  let themes = $state<CustomTheme[]>([]);
  let activeId = $state<string>(currentThemeId());
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);
  let editing = $state<CustomTheme | null>(null);
  let importText = $state("");
  let showImport = $state(false);
  let fileInput: HTMLInputElement | null = null;

  const load = async () => {
    try {
      themes = await api.listCustomThemes();
      activeId = (await api.getTheme()) ?? currentThemeId();
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  };

  onMount(() => void load());

  const apply = async (id: string) => {
    busy = true;
    error = null;
    try {
      await api.setTheme(id);
      applyThemeId(id, themes);
      activeId = id;
      onThemeApplied?.(id);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const startNew = () => {
    editing = blankCustomTheme("dark");
    error = null;
  };

  const startEdit = (theme: CustomTheme) => {
    editing = { ...theme, colors: { ...theme.colors } };
    error = null;
  };

  const saveEditing = async () => {
    if (!editing) return;
    busy = true;
    error = null;
    try {
      const clean = validateCustomTheme(editing);
      themes = await api.saveCustomTheme(clean);
      if (activeId === `custom:${clean.id}`) applyThemeId(`custom:${clean.id}`, themes);
      notice = `“${clean.name}” saved.`;
      editing = null;
    } catch (e: unknown) {
      error = e instanceof Error ? e.message : errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const remove = async (theme: CustomTheme) => {
    busy = true;
    error = null;
    try {
      themes = await api.deleteCustomTheme(theme.id);
      if (activeId === `custom:${theme.id}`) {
        await apply("dark");
      }
      notice = `“${theme.name}” deleted.`;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const doImport = async () => {
    busy = true;
    error = null;
    try {
      const imported = parseCustomThemesImport(importText);
      themes = await api.importCustomThemes(JSON.stringify(imported));
      notice = `${imported.length} ${imported.length === 1 ? "theme" : "themes"} imported.`;
      importText = "";
      showImport = false;
    } catch (e: unknown) {
      error = e instanceof Error ? e.message : errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const onFileChosen = async (file: File | undefined) => {
    if (!file) return;
    try {
      importText = await file.text();
      showImport = true;
    } catch {
      error = "That file could not be read.";
    }
  };

  const exportThemes = () => {
    const blob = new Blob([JSON.stringify(themes, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "localaide-themes.json";
    anchor.click();
    URL.revokeObjectURL(url);
  };

  const colorFields: { key: keyof CustomTheme["colors"]; label: string }[] = [
    { key: "bg", label: "Background" },
    { key: "surface", label: "Surface" },
    { key: "text", label: "Text" },
    { key: "accent", label: "Accent" },
  ];
</script>

<div id="setting-custom-themes">
  {#if error}<div class="mb-3"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mb-3 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  {#if themes.length === 0 && !editing}
    <p class="text-sm text-ink-400">No custom themes yet. Make one, or import a themes file.</p>
  {:else}
    <div class="space-y-2">
      {#each themes as theme (theme.id)}
        {@const themeId = `custom:${theme.id}`}
        <div class="flex flex-wrap items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 p-3.5">
          <span class="flex h-9 w-9 shrink-0 overflow-hidden rounded-md border border-ink-700" aria-hidden="true">
            <span class="w-1/2" style={`background:${theme.colors.bg}`}></span>
            <span class="w-1/2" style={`background:${theme.colors.accent}`}></span>
          </span>
          <span class="min-w-0 flex-1">
            <span class="block truncate text-sm font-semibold text-ink-100">{theme.name}</span>
            <span class="block text-xs text-ink-500">{theme.base === "dark" ? "Dark base" : "Light base"}</span>
          </span>
          {#if activeId === themeId}
            <span class="text-sm text-emerald-300">In use</span>
          {:else}
            <Button variant="secondary" disabled={busy} onclick={() => void apply(themeId)}>Use</Button>
          {/if}
          <Button variant="subtle" disabled={busy} onclick={() => startEdit(theme)}>Edit</Button>
          <Button variant="danger" disabled={busy} onclick={() => void remove(theme)}>Delete</Button>
        </div>
      {/each}
    </div>
  {/if}

  {#if editing}
    {@const e = editing}
    <div class="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <h4 class="font-semibold text-ink-50">{themes.some((t) => t.id === e.id) ? "Edit theme" : "New theme"}</h4>
      <div class="mt-3 grid gap-3 sm:grid-cols-2">
        <label class="text-sm text-ink-400">Name
          <input bind:value={editing.name} maxlength={40} placeholder="e.g. Midnight ember" class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
        </label>
        <label class="text-sm text-ink-400">Base
          <select bind:value={editing.base} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
            <option value="dark">Dark</option>
            <option value="light">Light</option>
          </select>
        </label>
        {#each colorFields as field (field.key)}
          <label class="text-sm text-ink-400">{field.label}
            <span class="mt-1 flex items-center gap-2">
              <input
                type="color"
                aria-label={`${field.label} color`}
                value={editing.colors[field.key]}
                oninput={(e) => {
                  const value = e.currentTarget.value;
                  if (isHexColor(value) && editing) editing.colors[field.key] = value;
                }}
                class="h-10 w-12 shrink-0 cursor-pointer rounded-md border border-ink-700 bg-ink-950"
              />
              <input
                bind:value={editing.colors[field.key]}
                aria-label={`${field.label} hex color`}
                class="h-10 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 font-mono text-sm text-ink-100 outline-none focus:border-edge"
              />
            </span>
          </label>
        {/each}
      </div>
      <div class="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="subtle" onclick={() => (editing = null)}>Cancel</Button>
        <Button variant="primary" disabled={busy || !editing.name.trim()} onclick={() => void saveEditing()}>{busy ? "Saving…" : "Save theme"}</Button>
      </div>
    </div>
  {/if}

  <div class="mt-3 flex flex-wrap gap-2">
    {#if !editing}<Button variant="secondary" disabled={busy} onclick={startNew}>New theme</Button>{/if}
    <Button variant="secondary" disabled={busy} onclick={() => (showImport = !showImport)}>Import…</Button>
    <Button variant="secondary" disabled={busy || themes.length === 0} onclick={exportThemes}>Export all</Button>
    <input
      type="file"
      accept=".json,application/json"
      class="hidden"
      bind:this={fileInput}
      onchange={(e) => void onFileChosen(e.currentTarget.files?.[0])}
    />
    <Button variant="subtle" disabled={busy} onclick={() => fileInput?.click()}>Import from file…</Button>
  </div>

  {#if showImport}
    <div class="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <label class="block text-sm text-ink-400" for="theme-import">Paste themes JSON (an array of themes)</label>
      <textarea id="theme-import" rows={4} bind:value={importText} placeholder={'[{"name":"Midnight","base":"dark","colors":{"bg":"#141414","surface":"#212121","text":"#ececec","accent":"#339cff"}}]'} class="mt-1 w-full rounded-md border border-ink-700 bg-ink-950 p-3 font-mono text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge"></textarea>
      <div class="mt-3 flex justify-end gap-2">
        <Button variant="subtle" onclick={() => (showImport = false)}>Cancel</Button>
        <Button variant="primary" disabled={busy || !importText.trim()} onclick={() => void doImport()}>Import</Button>
      </div>
    </div>
  {/if}
</div>
