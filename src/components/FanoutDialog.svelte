<script lang="ts">
  // Multi-model fanout: one prompt to several picker models at once. Each
  // answer lands in its own thread, so the models can be compared side by
  // side in the sidebar. A model that cannot run (switched-off provider,
  // unloaded local model) answers with its reason instead of dropping out.
  import Modal from "./Modal.svelte";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { loadThreads, openChat } from "../lib/chats.svelte";
  import { shortName } from "../lib/modelPicker";
  import type { FanoutAnswer, ModelChoice } from "../lib/api/bindings";

  let { targets, folder, onClose }: { targets: ModelChoice[]; folder: string | null; onClose: () => void } = $props();

  let prompt = $state("");
  let answers = $state<FanoutAnswer[]>([]);
  let busy = $state(false);
  let ran = $state(false);
  let error = $state<string | null>(null);
  // The thread each answer opened in, by model key.
  let threadIds = $state<Record<string, string>>({});

  const run = async () => {
    if (!prompt.trim() || busy || targets.length === 0) return;
    busy = true;
    error = null;
    answers = [];
    threadIds = {};
    try {
      answers = await api.fanoutChat(
        targets.map((t) => t.key),
        prompt.trim(),
      );
      ran = true;
      // One thread per answer, saved at once so the sidebar shows them.
      const now = Date.now();
      const title = `Compare: ${prompt.trim().slice(0, 40)}${prompt.trim().length > 40 ? "…" : ""}`;
      const created: Record<string, string> = {};
      for (let i = 0; i < answers.length; i++) {
        const answer = answers[i];
        if (!answer.text.trim()) continue;
        const id = `t_${now}_${i}`;
        await api.saveChatThread(
          id,
          title,
          null,
          [
            { role: "user", content: prompt.trim(), ts: now },
            { role: "assistant", content: answer.text, ts: now },
          ],
          folder,
          answer.key,
        );
        created[answer.key] = id;
      }
      threadIds = created;
      await loadThreads();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const openThread = (answer: FanoutAnswer) => {
    const id = threadIds[answer.key];
    if (!id) return;
    openChat({ id, title: `Compare: ${prompt.trim().slice(0, 40)}`, created_at: Date.now(), updated_at: Date.now(), message_count: 2, folder, model_key: answer.key });
    onClose();
  };
</script>

<Modal title="Compare models" onClose={onClose} size="lg">
  <label class="mb-1 block text-sm text-ink-400" for="fanout-prompt">Prompt</label>
  <textarea id="fanout-prompt" bind:value={prompt} rows="3" class="min-h-20 w-full resize-y rounded-md border border-ink-700 bg-ink-950 px-2 py-2 text-sm text-ink-100 placeholder:text-ink-400" placeholder="Ask the same question of each model…" disabled={busy}></textarea>

  <div class="mt-4 flex flex-wrap items-center gap-1.5" role="group" aria-label="Models">
    {#each targets as t (t.key)}
      <span class="inline-flex items-center gap-1.5 rounded-full border border-ink-700 px-2.5 py-0.5 text-xs text-ink-200"><Icon name={t.local ? "computer" : "cloud"} class="h-3 w-3 text-ink-400" />{shortName(t)}</span>
    {/each}
  </div>
  <p class="mt-2 text-xs text-ink-500">Each answer opens in its own chat, on that model — compare them from the sidebar.</p>

  {#if error}
    <p class="mt-3 rounded-md border border-red-900 bg-red-950/40 px-3 py-2 text-sm text-red-300" role="alert">{error}</p>
  {/if}

  {#if ran && answers.length > 0}
    <div class="mt-4 space-y-2">
      {#each answers as answer (answer.key)}
        <div class="rounded-lg border border-ink-700 bg-ink-950 p-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-sm font-medium text-ink-200">{answer.label}</span>
            {#if threadIds[answer.key]}
              <Button variant="subtle" onclick={() => openThread(answer)}>Open chat</Button>
            {/if}
          </div>
          {#if answer.error}
            <p class="mt-1 text-sm text-ink-400">{answer.error}</p>
          {:else}
            <p class="mt-1 whitespace-pre-wrap text-sm text-ink-300">{answer.text.slice(0, 600)}{answer.text.length > 600 ? "…" : ""}</p>
          {/if}
        </div>
      {/each}
    </div>
  {/if}

  {#snippet footer()}
    <Button variant="subtle" onclick={onClose}>Close</Button>
    <Button onclick={() => void run()} disabled={!prompt.trim() || busy || targets.length === 0}>{busy ? "Asking…" : ran ? "Ask again" : "Send to all"}</Button>
  {/snippet}
</Modal>
