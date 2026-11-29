<script lang="ts">
  // Settings → Projects: per-project defaults for the selected project
  // folder. A project default wins over the app-wide last-used model for
  // new chats in that folder, and a project system prompt wins over the
  // app-wide one. Every value shows its scope: Project default or App setting.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import StatusBadge from "./StatusBadge.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { chats } from "../lib/chats.svelte";
  import {
    clearProjectDefault,
    defaultFor,
    loadProjectDefaults,
    saveProjectDefaults,
    setProjectDefault,
    setProjectSystemPrompt,
    type ProjectDefault,
  } from "../lib/projectDefaults";
  import { projectOverrideSummary, scopeLabel } from "../lib/settingsScope";

  const EFFORTS = [
    { value: "auto", label: "Default" },
    { value: "off", label: "Off" },
    { value: "minimal", label: "Minimal" },
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
  ];

  let defaults = $state<Record<string, ProjectDefault>>(loadProjectDefaults());
  let folder = $state<string>("");
  let localModels = $state<{ key: string; name: string }[]>([]);
  let error = $state<string | null>(null);
  let saved = $state<string | null>(null);

  const folders = $derived(
    [...new Set([...chats.folders, ...Object.keys(defaults)])].sort((a, b) => a.localeCompare(b)),
  );
  const project = $derived(folder ? defaultFor(defaults, folder) : null);
  const overrides = $derived(projectOverrideSummary(project));
  const modelOptions = $derived.by(() => {
    const options = [...localModels];
    for (const entry of Object.values(defaults)) {
      if (entry.model_key && !options.some((o) => o.key === entry.model_key)) {
        options.push({ key: entry.model_key, name: entry.model_key });
      }
    }
    return options;
  });
  const folderName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

  onMount(async () => {
    try {
      localModels = (await api.listModels())
        .filter((m) => m.kind === "chat" || m.kind === "code")
        .map((m) => ({ key: `local:${m.id}`, name: m.name || m.id }));
    } catch {
      localModels = [];
    }
    if (folders.length > 0 && !folder) folder = folders[0];
  });

  const setModel = (key: string) => {
    if (!folder || !key) return;
    defaults = setProjectDefault(defaults, folder, key, project?.effort ?? null);
    saveProjectDefaults(defaults);
    saved = `“${folderName(folder)}” now starts new chats on ${key}.`;
  };

  const setEffort = (effort: string) => {
    if (!folder || !project) return;
    defaults = setProjectDefault(defaults, folder, project.model_key, effort === "auto" ? null : effort);
    saveProjectDefaults(defaults);
    saved = "Thinking effort saved for this project.";
  };

  const savePrompt = (value: string) => {
    if (!folder || !project) return;
    defaults = setProjectSystemPrompt(defaults, folder, value);
    saveProjectDefaults(defaults);
    saved = value.trim()
      ? "Project system prompt saved. New chats in this folder use it."
      : "Project system prompt cleared. New chats use the app-wide prompt.";
  };

  const clear = () => {
    if (!folder) return;
    defaults = clearProjectDefault(defaults, folder);
    saveProjectDefaults(defaults);
    saved = `Project defaults cleared for “${folderName(folder)}”.`;
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Projects</h2>
  <p class="mt-1 text-sm text-ink-400">Defaults for one project folder. They apply to new chats in that folder only — plain chats keep the app-wide settings.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if saved}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{saved}</p>{/if}

  {#if folders.length === 0}
    <div class="mt-6 rounded-lg border border-dashed border-ink-700 p-6 text-center text-sm text-ink-300">
      No project folders yet. Start a chat in a folder (the folder button in the sidebar) and it appears here.
    </div>
  {:else}
    <div class="mt-6">
      <label class="block text-sm text-ink-400" for="project-folder">Project folder</label>
      <select
        id="project-folder"
        bind:value={folder}
        class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge"
      >
        {#each folders as path (path)}
          <option value={path}>{folderName(path)} — {path}</option>
        {/each}
      </select>
    </div>

    {#if folder && project}
      <div class="mt-6" id="setting-projects">
        <SettingsGroup>
          <SettingsRow icon="models" title="Model" description="New chats in this folder start on this model.">
            {#snippet control()}
              <span class="flex items-center gap-2">
                <StatusBadge label={overrides.model ? scopeLabel("project") : scopeLabel("global")} tone={overrides.model ? "ok" : "idle"} />
                <select
                  aria-label="Project model"
                  class="h-9 max-w-64 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge"
                  value={project.model_key}
                  onchange={(e) => setModel(e.currentTarget.value)}
                >
                  {#each modelOptions as option (option.key)}
                    <option value={option.key}>{option.name}</option>
                  {/each}
                </select>
              </span>
            {/snippet}
          </SettingsRow>
          <SettingsRow icon="brain" title="Thinking effort" description="How hard the model thinks on new chats in this folder. Default follows the model." class="border-t border-ink-800">
            {#snippet control()}
              <span class="flex items-center gap-2">
                <StatusBadge label={overrides.effort ? scopeLabel("project") : scopeLabel("global")} tone={overrides.effort ? "ok" : "idle"} />
                <select
                  aria-label="Project thinking effort"
                  class="h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge"
                  value={project.effort ?? "auto"}
                  onchange={(e) => setEffort(e.currentTarget.value)}
                >
                  {#each EFFORTS as effort (effort.value)}
                    <option value={effort.value}>{effort.label}</option>
                  {/each}
                </select>
              </span>
            {/snippet}
          </SettingsRow>
        </SettingsGroup>

        <h3 class="mb-2 mt-7 flex items-center gap-2 text-[15px] font-semibold text-ink-50">
          System prompt
          <StatusBadge label={overrides.systemPrompt ? scopeLabel("project") : scopeLabel("global")} tone={overrides.systemPrompt ? "ok" : "idle"} />
        </h3>
        <textarea
          aria-label="Project system prompt"
          rows={4}
          placeholder="Leave empty to use the app-wide system prompt for new chats in this folder."
          class="w-full rounded-lg border border-ink-700 bg-ink-950 p-3 text-sm leading-6 text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge"
          value={project.system_prompt ?? ""}
          onchange={(e) => savePrompt(e.currentTarget.value)}
        ></textarea>
        <p class="mt-2 text-sm text-ink-400">Only new chats in this folder pick it up. A chat you already started keeps its own prompt, which you can edit from the chat's settings.</p>

        <div class="mt-6 flex justify-end">
          <Button variant="subtle" onclick={clear}>Clear this project's defaults</Button>
        </div>
      </div>
    {:else if folder}
      <div class="mt-6 rounded-lg border border-ink-700 bg-ink-900 p-5">
        <p class="text-sm text-ink-300">“{folderName(folder)}” has no project defaults yet — new chats there start on the last-used model.</p>
        <p class="mt-2 text-sm text-ink-400">Pick a model in the chat while this folder is active, or set one here:</p>
        <div class="mt-3 flex flex-wrap gap-2">
          {#if modelOptions.length > 0}
            <select
              aria-label="Project model"
              class="h-10 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge"
              onchange={(e) => setModel(e.currentTarget.value)}
            >
              <option value="">Choose a model…</option>
              {#each modelOptions as option (option.key)}
                <option value={option.key}>{option.name}</option>
              {/each}
            </select>
          {:else}
            <p class="text-sm text-ink-400">No local models are installed yet — install one on the Models screen first.</p>
          {/if}
        </div>
      </div>
    {/if}
  {/if}
  <p class="mt-6 text-sm text-ink-500">LocalAide has one environment, so there is no per-environment scope here — only the app-wide setting and the per-project override above.</p>
</div>
