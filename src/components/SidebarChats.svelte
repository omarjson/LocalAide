<script lang="ts">
  // Saved chats in the sidebar, under Chat: chats that work in a project
  // folder are grouped by folder, plain chats come after them.
  import { slide } from "svelte/transition";
  import Icon from "./Icon.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { chats, deleteChat, forgetFolder, groupChats, newChat, newChatInFolder, openChat } from "../lib/chats.svelte";
  import { archiveThread, isArchived } from "../lib/archivedThreads.svelte";
  import { beta } from "../lib/beta.svelte";
  import { dur, motion } from "../lib/motion";
  import { portal } from "../lib/portal";
  import { fileManagerName } from "../lib/platform";
  import { showToast } from "../lib/toast.svelte";
  import type { ChatThread } from "../lib/api/bindings";

  let { onOpen }: { onOpen?: () => void } = $props();

  let query = $state("");
  let closed = $state<Record<string, boolean>>({});
  let more = $state<Record<string, boolean>>({});
  let pendingDelete = $state<ChatThread | null>(null);
  let pendingProjectDelete = $state<{ name: string; path: string; threads: ChatThread[] } | null>(null);

  // Archived threads never list here; they live in Settings → Archived threads.
  const visibleThreads = $derived(chats.threads.filter((t) => !isArchived(t.id)));
  const groups = $derived(groupChats(visibleThreads, chats.folders, query));
  // Working shelf (Beta): running work stays in Priority at the top, and
  // the rest is already ordered by last reply (listThreads sorts by updated_at).
  const runningThreads = $derived.by(() => {
    if (!beta.settings.working_shelf) return [] as ChatThread[];
    const byId = new Map(visibleThreads.map((t) => [t.id, t]));
    return chats.tabs
      .filter((tab) => tab.busy && tab.id)
      .map((tab) => byId.get(tab.id as string))
      .filter((t): t is ChatThread => !!t);
  });
  const LIMIT = 6;

  const open = (t: ChatThread) => {
    // Tabs make switching free: each chat streams in its own tab.
    openChat(t);
    onOpen?.();
  };
  const start = (folder: string | null) => {
    newChat(folder);
    onOpen?.();
  };
  const startInFolder = async () => {
    try {
      if (await newChatInFolder()) onOpen?.();
    } catch (e: unknown) {
      showToast(`The folder could not be opened: ${errorMessage(e)}`, "error");
    }
  };
  const archive = (t: ChatThread) => {
    archiveThread(t.id);
    showToast(`“${t.title}” archived. Restore it in Settings → Archived threads.`);
  };
  const confirmDelete = async () => {
    const t = pendingDelete;
    pendingDelete = null;
    if (!t) return;
    try {
      await deleteChat(t.id);
    } catch (e: unknown) {
      showToast(`That chat could not be deleted: ${errorMessage(e)}`, "error");
    }
  };
  const confirmProjectDelete = async () => {
    const project = pendingProjectDelete;
    pendingProjectDelete = null;
    if (!project) return;
    try {
      for (const t of project.threads) {
        await deleteChat(t.id);
      }
      forgetFolder(project.path);
    } catch (e: unknown) {
      showToast(`The project could not be deleted: ${errorMessage(e)}`, "error");
    }
  };
</script>

{#snippet row(t: ChatThread)}
  <div class={`chat-row group ${t.id === chats.activeId ? "chat-row-on" : ""}`}>
    <button type="button" class="min-w-0 flex-1 truncate py-1.5 pl-2.5 pr-1 text-left" aria-current={t.id === chats.activeId ? "true" : undefined} onclick={() => open(t)} title={t.title}>{t.title}</button>
    <button type="button" class="chat-row-del" aria-label={`Archive chat ${t.title}`} title="Archive chat" onclick={() => archive(t)}><Icon name="archive" class="h-3.5 w-3.5" /></button>
    <button type="button" class="chat-row-del" aria-label={`Delete chat ${t.title}`} title="Delete chat" onclick={() => (pendingDelete = t)}><Icon name="trash" class="h-3.5 w-3.5" /></button>
  </div>
{/snippet}

<div class="mt-2 space-y-0.5 pb-2" aria-label="Saved chats" role="group">
  <!-- GOAT's thread header: one row, a quiet search field that grows, then
       the new-thread icons. No section label. -->
  <div class="flex items-center gap-1 px-1.5 pb-1 pt-2">
    <input type="search" bind:value={query} aria-label="Find a chat" placeholder="Search chats" class="h-8 min-w-0 flex-1 rounded-md bg-transparent px-2 text-sm text-ink-100 placeholder:text-ink-500 transition-colors hover:bg-veil/5 focus:bg-veil/5" />
    <button type="button" class="side-icon" aria-label="New chat" title="New chat (Ctrl+N)" onclick={() => start(null)}><Icon name="square_pen" class="h-4 w-4" /></button>
    <button type="button" class="side-icon" aria-label="New chat in a folder" title="New chat in a project folder" onclick={() => void startInFolder()}><Icon name="folder-plus" class="h-4 w-4" /></button>
  </div>

  {#if runningThreads.length > 0}
    <div class="px-1.5 pb-1 pt-1">
      <div class="flex items-center gap-1.5 px-1 pb-0.5 text-xs font-semibold text-ink-500">
        <span class="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true"></span>
        Priority — running now
      </div>
      {#each runningThreads as t (t.id)}{@render row(t)}{/each}
    </div>
  {/if}

  {#each groups.folders as g (g.path)}
    <div>
      <div class="folder-row group">
        <button type="button" class="flex min-w-0 flex-1 items-center gap-1.5 py-1.5 pl-2.5 text-left" aria-expanded={!closed[g.path]} onclick={() => (closed[g.path] = !closed[g.path])} title={g.path}>
          <Icon name={closed[g.path] ? "folder" : "folder-open"} class="h-3.5 w-3.5 shrink-0 text-ink-400" />
          <span class="truncate font-medium">{g.name}</span>
          <span class="text-xs tabular-nums text-ink-600">{g.threads.length || ""}</span>
        </button>
        <button type="button" class="chat-row-del" aria-label={`New chat in ${g.name}`} title={`New chat in ${g.name}`} onclick={() => start(g.path)}><Icon name="plus" class="h-3.5 w-3.5" /></button>
        <button type="button" class="chat-row-del" aria-label={`Show ${g.name} in ${fileManagerName()}`} title={`Show in ${fileManagerName()}`} onclick={() => void api.revealFile("", g.path).catch((e: unknown) => showToast(errorMessage(e), "error"))}><Icon name="external" class="h-3.5 w-3.5" /></button>
        {#if g.threads.length > 0}
          <button type="button" class="chat-row-del" aria-label={`Delete project ${g.name}`} title="Delete project" onclick={() => (pendingProjectDelete = { name: g.name, path: g.path, threads: g.threads })}><Icon name="trash" class="h-3.5 w-3.5" /></button>
        {:else}
          <button type="button" class="chat-row-del" aria-label={`Remove ${g.name} from the list`} title="Remove from the list" onclick={() => forgetFolder(g.path)}><Icon name="close" class="h-3.5 w-3.5" /></button>
        {/if}
      </div>
      {#if !closed[g.path]}
        <div class="ml-3 border-l border-ink-800 pl-1" transition:slide={{ duration: dur(motion.fast) }}>
          {#each g.threads.slice(0, more[g.path] ? undefined : LIMIT) as t (t.id)}{@render row(t)}{/each}
          {#if g.threads.length > LIMIT && !more[g.path]}
            <button type="button" class="px-2 py-1 text-xs text-ink-500 hover:text-ink-200" onclick={() => (more[g.path] = true)}>Show {g.threads.length - LIMIT} more</button>
          {/if}
          {#if g.threads.length === 0}<p class="px-2 py-1 text-xs text-ink-600">No chats yet</p>{/if}
        </div>
      {/if}
    </div>
  {/each}

  {#if groups.folders.length > 0 && groups.plain.length > 0}
    <button
      type="button"
      class="flex w-full items-center gap-1.5 px-2 pb-0.5 pt-2 text-left text-xs font-semibold text-ink-600 hover:text-ink-400"
      aria-expanded={!closed["__plain__"]}
      onclick={() => (closed["__plain__"] = !closed["__plain__"])}
      title={closed["__plain__"] ? "Show plain chats" : "Hide plain chats"}
    >
      <Icon name="chevron-down" class={`h-3 w-3 shrink-0 transition-transform duration-200 ${closed["__plain__"] ? "-rotate-90" : ""}`} />
      Plain chats
      <span class="tabular-nums">{groups.plain.length}</span>
    </button>
  {/if}
  {#if !closed["__plain__"]}
    {#each groups.plain.slice(0, more[""] ? undefined : 12) as t (t.id)}{@render row(t)}{/each}
    {#if groups.plain.length > 12 && !more[""]}
      <button type="button" class="px-2 py-1 text-xs text-ink-500 hover:text-ink-200" onclick={() => (more[""] = true)}>Show {groups.plain.length - 12} more</button>
    {/if}
  {/if}
  {#if visibleThreads.length === 0 && groups.folders.length === 0}
    <p class="px-2 py-1 text-xs leading-5 text-ink-600">Chats save themselves after the first answer.</p>
  {:else if query && groups.plain.length === 0 && groups.folders.length === 0}
    <p class="px-2 py-1 text-xs text-ink-600">No chat matches.</p>
  {/if}
</div>

{#if pendingDelete}
  <!-- The sidebar animates with a transform, which traps fixed-position
       children; the dialog renders at the document root instead. -->
  <div use:portal>
    <ConfirmDialog
      title="Delete this chat?"
      message={`“${pendingDelete.title}” is removed from this computer. You cannot undo it.`}
      confirmLabel="Delete chat"
      onConfirm={() => void confirmDelete()}
      onCancel={() => (pendingDelete = null)}
    />
  </div>
{/if}
{#if pendingProjectDelete}
  <div use:portal>
    <ConfirmDialog
      title={`Delete project “${pendingProjectDelete.name}”?`}
      message={`This deletes its ${pendingProjectDelete.threads.length} ${pendingProjectDelete.threads.length === 1 ? "chat" : "chats"} and removes the project from the list. The folder and its files stay on disk. You cannot undo it.`}
      confirmLabel="Delete project"
      onConfirm={() => void confirmProjectDelete()}
      onCancel={() => (pendingProjectDelete = null)}
    />
  </div>
{/if}

<style>
  .side-icon {
    display: grid;
    height: 1.5rem;
    width: 1.5rem;
    place-items: center;
    border-radius: 0.375rem;
    color: var(--color-ink-500);
    transition: background-color 120ms ease-out, color 120ms ease-out;
  }
  .side-icon:hover {
    background: color-mix(in oklab, var(--color-veil) 7%, transparent);
    color: var(--color-ink-100);
  }
  .chat-row,
  .folder-row {
    display: flex;
    align-items: center;
    min-height: 2.25rem;
    border-radius: 0.375rem;
    font-size: 0.875rem;
    color: var(--color-ink-400);
    transition: background-color 120ms ease-out, color 120ms ease-out;
  }
  .folder-row {
    color: var(--color-ink-300);
  }
  .chat-row:hover,
  .folder-row:hover {
    background: color-mix(in oklab, var(--color-veil) 5%, transparent);
    color: var(--color-ink-100);
  }
  .chat-row-on {
    background: color-mix(in oklab, var(--color-veil) 7%, transparent);
    color: var(--color-ink-50);
  }
  .chat-row-del {
    display: grid;
    height: 1.5rem;
    width: 1.5rem;
    flex-shrink: 0;
    place-items: center;
    border-radius: 0.35rem;
    color: var(--color-ink-500);
    opacity: 0;
    transition: opacity 120ms ease-out, color 120ms ease-out;
  }
  .chat-row:hover .chat-row-del,
  .folder-row:hover .chat-row-del,
  .chat-row-del:focus-visible {
    opacity: 1;
  }
  .chat-row-del:hover {
    color: var(--color-ink-50);
  }
</style>
