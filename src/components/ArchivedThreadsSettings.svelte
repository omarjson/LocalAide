<script lang="ts">
  // Settings → Archived threads: restore a hidden chat to the sidebar, or
  // delete it for good. Archiving never deletes the file — it only hides
  // the thread — so restoring is exact, and deleting is the only
  // destructive step here.
  import { onMount } from "svelte";
  import Button from "./Button.svelte";
  import ConfirmDialog from "./ConfirmDialog.svelte";
  import ErrorBanner from "./ErrorBanner.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { archived, unarchiveThread } from "../lib/archivedThreads.svelte";
  import { archivedIdsSorted } from "../lib/archivedThreads";
  import { openChat } from "../lib/chats.svelte";
  import { screenRequest } from "../lib/nav.svelte";
  import type { ChatThread } from "../lib/api/bindings";

  let threads = $state<ChatThread[]>([]);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let loading = $state(true);
  let pendingDelete = $state<ChatThread | null>(null);

  const archivedList = $derived.by(() => {
    const byId = new Map(threads.map((t) => [t.id, t]));
    return archivedIdsSorted(archived.ids)
      .map((id) => byId.get(id))
      .filter((t): t is ChatThread => !!t);
  });
  // Archived ids whose file is already gone (deleted elsewhere).
  const orphaned = $derived(
    archivedIdsSorted(archived.ids).filter((id) => !threads.some((t) => t.id === id)),
  );

  onMount(async () => {
    try {
      threads = await api.listChatThreads();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      loading = false;
    }
  });

  const restore = (thread: ChatThread) => {
    unarchiveThread(thread.id);
    notice = `“${thread.title}” is back in the sidebar.`;
  };

  const open = (thread: ChatThread) => {
    openChat(thread);
    screenRequest.screen = "chat";
    screenRequest.tick += 1;
  };

  const confirmDelete = async () => {
    const thread = pendingDelete;
    pendingDelete = null;
    if (!thread) return;
    try {
      await api.deleteChatThread(thread.id);
      unarchiveThread(thread.id);
      threads = threads.filter((t) => t.id !== thread.id);
      notice = `“${thread.title}” was deleted.`;
    } catch (e: unknown) {
      error = errorMessage(e);
    }
  };

  const dropOrphan = (id: string) => {
    unarchiveThread(id);
    notice = "The stale archive entry was removed.";
  };

  const archivedDate = (id: string) => {
    const at = archived.ids[id];
    return at ? new Date(at).toLocaleString() : "";
  };
</script>

<div>
  <h2 class="text-xl font-semibold text-ink-50">Archived threads</h2>
  <p class="mt-1 text-sm text-ink-400">Chats you hid from the sidebar. Restore one, open it, or delete it for good.</p>
  {#if error}<div class="mt-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mt-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  <div class="mt-6" id="setting-archived-threads">
    {#if loading}
      <div class="rounded-lg border border-ink-700 bg-ink-900 p-10 text-center text-sm text-ink-400">Loading archived chats…</div>
    {:else if archivedList.length === 0 && orphaned.length === 0}
      <div class="rounded-lg border border-dashed border-ink-700 p-6 text-center text-sm text-ink-300">
        Nothing archived. Archive a chat from the trash-menu button next to it in the sidebar.
      </div>
    {:else}
      <div class="space-y-2">
        {#each archivedList as thread (thread.id)}
          <div class="flex flex-wrap items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 p-3.5">
            <div class="min-w-0 flex-1">
              <div class="truncate text-sm font-semibold text-ink-100">{thread.title}</div>
              <div class="mt-0.5 text-xs text-ink-500">
                Archived {archivedDate(thread.id)} · {thread.message_count} {thread.message_count === 1 ? "message" : "messages"}{thread.folder ? ` · ${thread.folder.split(/[\\/]/).pop()}` : ""}
              </div>
            </div>
            <div class="flex gap-2">
              <Button variant="secondary" onclick={() => open(thread)}>Open</Button>
              <Button variant="secondary" onclick={() => restore(thread)}>Restore</Button>
              <Button variant="danger" onclick={() => (pendingDelete = thread)}>Delete</Button>
            </div>
          </div>
        {/each}
        {#each orphaned as id (id)}
          <div class="flex flex-wrap items-center gap-3 rounded-lg border border-ink-700 bg-ink-900 p-3.5">
            <div class="min-w-0 flex-1">
              <div class="truncate font-mono text-sm text-ink-300">{id}</div>
              <div class="mt-0.5 text-xs text-ink-500">Its chat file is already gone.</div>
            </div>
            <Button variant="subtle" onclick={() => dropOrphan(id)}>Remove entry</Button>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

{#if pendingDelete}
  <ConfirmDialog
    title="Delete this archived chat?"
    message={`“${pendingDelete.title}” is removed from this computer. You cannot undo it.`}
    confirmLabel="Delete chat"
    onConfirm={() => void confirmDelete()}
    onCancel={() => (pendingDelete = null)}
  />
{/if}
