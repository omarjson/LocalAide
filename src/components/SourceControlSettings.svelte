<script lang="ts">
  // Settings → Source control: host accounts for GitHub, GitLab, Bitbucket,
  // Azure DevOps, Forgejo, GitCafe and Cursor. The accounts are stored
  // here; the Source control screen connects them (test), lists their
  // repositories and pull requests, and runs reviews and merges. Nothing
  // here makes a network call, and nothing here claims a host is connected.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import SettingsGroup from "./SettingsGroup.svelte";
  import SettingsRow from "./SettingsRow.svelte";
  import StatusBadge from "./StatusBadge.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type { SourceControlHost, SourceControlSettings } from "../lib/api/bindings";

  const PROVIDERS = [
    { value: "github", label: "GitHub", placeholder: "https://github.com (optional)" },
    { value: "gitlab", label: "GitLab", placeholder: "https://gitlab.com, or your own instance" },
    { value: "bitbucket", label: "Bitbucket", placeholder: "https://bitbucket.org (optional)" },
    { value: "azure", label: "Azure DevOps", placeholder: "https://dev.azure.com/your-org" },
    { value: "forgejo", label: "Forgejo", placeholder: "https://your-forgejo-instance" },
    { value: "gitcafe", label: "GitCafe", placeholder: "https://git.cafe" },
    { value: "cursor-origin", label: "Cursor", placeholder: "No public API — local checkout only" },
  ];

  let settings = $state<SourceControlSettings | null>(null);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);
  let showForm = $state(false);
  let editingId = $state<string | null>(null);
  let provider = $state("github");
  let label = $state("");
  let baseUrl = $state("");
  let username = $state("");
  let token = $state("");

  const providerLabel = (value: string) => PROVIDERS.find((p) => p.value === value)?.label ?? value;
  const placeholder = $derived(PROVIDERS.find((p) => p.value === provider)?.placeholder ?? "");

  onMount(async () => {
    try {
      settings = await api.getSourceControl();
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  });

  const saveAll = async (next: SourceControlSettings) => {
    busy = true;
    error = null;
    try {
      settings = await api.setSourceControl(next);
      return true;
    } catch (e: unknown) {
      error = errorMessage(e);
      return false;
    } finally {
      busy = false;
    }
  };

  const openAdd = () => {
    editingId = null;
    provider = "github";
    label = "";
    baseUrl = "";
    username = "";
    token = "";
    showForm = true;
  };

  const openEdit = (host: SourceControlHost) => {
    editingId = host.id;
    provider = host.provider;
    label = host.label;
    baseUrl = host.base_url ?? "";
    username = host.username ?? "";
    token = "";
    showForm = true;
  };

  const saveHost = async () => {
    if (!settings) return;
    const host: SourceControlHost = {
      id: editingId ?? `host_${Date.now().toString(36)}`,
      provider,
      label: label.trim(),
      base_url: baseUrl.trim() || null,
      username: username.trim() || null,
      token: token || (settings.hosts.find((h) => h.id === editingId)?.token ?? ""),
    };
    const hosts = editingId
      ? settings.hosts.map((h) => (h.id === editingId ? host : h))
      : [...settings.hosts, host];
    if (await saveAll({ hosts })) {
      notice = editingId ? `“${host.label}” saved.` : `“${host.label}” added. Test it from the Source control screen.`;
      showForm = false;
    }
  };

  const removeHost = async (host: SourceControlHost) => {
    if (!settings) return;
    if (await saveAll({ hosts: settings.hosts.filter((h) => h.id !== host.id) })) {
      notice = `“${host.label}” removed.`;
    }
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Source control</h2>
  <p class="mt-1 text-sm text-ink-400">Host accounts for pull requests and reviews. They are stored here; the <button type="button" class="underline decoration-ink-600 underline-offset-2" onclick={() => { screenRequest.screen = "pullrequests"; screenRequest.tick += 1; }}>Source control screen</button> connects them, lists repositories and pull requests, and runs reviews and merges.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  <div class="mt-6" id="setting-source-control">
    {#if !settings}
      <div class="skeleton h-24"></div>
    {:else if settings.hosts.length === 0 && !showForm}
      <div class="rounded-lg border border-dashed border-ink-700 p-6 text-center">
        <p class="text-sm text-ink-300">No source-control hosts yet.</p>
        <Button variant="primary" class="mt-4" onclick={openAdd}>Add a host</Button>
      </div>
    {:else}
      {#if settings.hosts.length > 0}
        <SettingsGroup>
          {#each settings.hosts as host (host.id)}
            <SettingsRow icon="git" title={host.label} description={`${providerLabel(host.provider)}${host.username ? ` · ${host.username}` : ""}${host.base_url ? ` · ${host.base_url}` : ""}`}>
              {#snippet control()}
                <span class="flex items-center gap-2">
                  <StatusBadge label={host.token ? "Token saved" : "No token"} tone={host.token ? "ok" : "idle"} />
                  <Button variant="secondary" onclick={() => openEdit(host)}>Edit</Button>
                  <Button variant="danger" disabled={busy} onclick={() => void removeHost(host)}>Remove</Button>
                </span>
              {/snippet}
            </SettingsRow>
          {/each}
        </SettingsGroup>
      {/if}
      {#if !showForm}
        <Button variant="secondary" class="mt-3" onclick={openAdd}>Add a host</Button>
      {/if}
    {/if}

    {#if showForm}
      <div class="mt-4 rounded-lg border border-ink-700 bg-ink-900 p-4">
        <h3 class="font-semibold text-ink-50">{editingId ? "Edit host" : "Add a host"}</h3>
        <div class="mt-3 grid gap-3 sm:grid-cols-2">
          <label class="text-sm text-ink-400">Provider
            <select bind:value={provider} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
              {#each PROVIDERS as option (option.value)}
                <option value={option.value}>{option.label}</option>
              {/each}
            </select>
          </label>
          <label class="text-sm text-ink-400">Label
            <input bind:value={label} placeholder="e.g. Work GitHub" class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
          </label>
          <label class="text-sm text-ink-400">Host address
            <input bind:value={baseUrl} placeholder={placeholder} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
          </label>
          <label class="text-sm text-ink-400">Username
            <input bind:value={username} placeholder="your account name" class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
          </label>
          <label class="text-sm text-ink-400 sm:col-span-2">Access token
            <input type="password" bind:value={token} autocomplete="off" placeholder={editingId ? "Keep the saved token" : "Personal access token (optional for now)"} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge" />
          </label>
        </div>
        <p class="mt-2 text-sm text-ink-400">The token is stored with your other keys on this computer. It is only sent to that host's own API, and only when you test the host or open its pull requests. GitCafe and Cursor have no public API LocalAide can call, so they stay local-checkout only.</p>
        <div class="mt-4 flex flex-wrap justify-end gap-2">
          <Button variant="subtle" onclick={() => (showForm = false)}>Cancel</Button>
          <Button variant="primary" disabled={busy || !label.trim()} onclick={() => void saveHost()}>{busy ? "Saving…" : "Save host"}</Button>
        </div>
      </div>
    {/if}
  </div>
  <p class="mt-6 text-sm text-ink-500">GitHub is fully wired (repos, pull requests, reviews, merges, labels, reviewers, checks, stacks). GitLab, Bitbucket, Forgejo and Azure DevOps cover repos and pull requests where their public API allows — the Source control screen says per host what is not wired.</p>
</div>
