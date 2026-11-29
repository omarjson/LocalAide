<script lang="ts">
  // The sidebar's activity view: what needs attention right now, instead of
  // the full chat list. GOAT's Mod+Alt+U switches its sidebar between the
  // project-grouped thread list and the activity (priority) list; this is
  // the same switch for LocalAide's data: chats that are answering right
  // now, then the most recently active threads.
  import { chats, focusTab, openChat } from "../lib/chats.svelte";
  import type { ChatThread } from "../lib/api/bindings";

  let { onOpen }: { onOpen?: () => void } = $props();

  const working = $derived(chats.tabs.filter((t) => t.busy));
  const recent = $derived(
    [...chats.threads].sort((a, b) => (b.updated_at ?? 0) - (a.updated_at ?? 0)).slice(0, 8),
  );

  const openWorking = (key: string) => {
    focusTab(key);
    onOpen?.();
  };
  const open = (t: ChatThread) => {
    openChat(t);
    onOpen?.();
  };
</script>

<div class="mt-2 space-y-0.5 pb-2" aria-label="Activity" role="group">
  <div class="px-2.5 pb-1 pt-2 text-xs font-semibold text-ink-500">Working now</div>
  {#if working.length === 0}
    <p class="px-2.5 py-1 text-sm text-ink-500">Nothing is answering right now.</p>
  {:else}
    {#each working as tab (tab.key)}
      <button
        type="button"
        class="act-row w-full"
        onclick={() => openWorking(tab.key)}
        title={tab.title}
      >
        <span class="busy-dot" aria-hidden="true"></span>
        <span class="min-w-0 flex-1 truncate py-1.5 text-left">{tab.title}</span>
      </button>
    {/each}
  {/if}

  <div class="px-2.5 pb-1 pt-3 text-xs font-semibold text-ink-500">Recently active</div>
  {#if recent.length === 0}
    <p class="px-2.5 py-1 text-sm text-ink-500">No chats yet — start one and it shows up here.</p>
  {:else}
    {#each recent as t (t.id)}
      <button
        type="button"
        class={`act-row w-full ${t.id === chats.activeId ? "act-row-on" : ""}`}
        onclick={() => open(t)}
        title={t.title}
      >
        <span class="min-w-0 flex-1 truncate py-1.5 pl-2.5 text-left">{t.title}</span>
      </button>
    {/each}
  {/if}
</div>

<style>
  .act-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.25rem;
    border-radius: 0.375rem;
    padding-left: 0.625rem;
    padding-right: 0.625rem;
    font-size: 0.875rem;
    color: var(--color-ink-400);
    transition: background-color 120ms ease-out, color 120ms ease-out;
  }
  .act-row:hover {
    background: color-mix(in oklab, var(--color-veil) 5%, transparent);
    color: var(--color-ink-100);
  }
  .act-row-on {
    background: color-mix(in oklab, var(--color-veil) 7%, transparent);
    color: var(--color-ink-50);
  }
  .busy-dot {
    height: 0.55rem;
    width: 0.55rem;
    flex-shrink: 0;
    border-radius: 9999px;
    background: var(--color-ember-400);
    animation: act-pulse var(--dur-loop) ease-in-out infinite;
  }
  @keyframes act-pulse {
    0%, 100% { opacity: 1; transform: scale(1); }
    50% { opacity: 0.45; transform: scale(0.8); }
  }
</style>
