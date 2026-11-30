<script lang="ts">
  // Bots: standing conversations that answer and spawn task threads.
  // A bot is a roster row (name, instructions, model, colour, tools) plus
  // one thread per chat; its memory is a per-bot file plus a shared
  // "all bots" file. Tasks are the bot's Work list: pin, mark done/read,
  // snooze, retry, and "Needs you" when the bot is stuck or asks back.
  import { onMount } from "svelte";
  import Button from "../components/Button.svelte";
  import ConfirmDialog from "../components/ConfirmDialog.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import ErrorBanner from "../components/ErrorBanner.svelte";
  import Icon from "../components/Icon.svelte";
  import PageHeader from "../components/PageHeader.svelte";
  import TextField from "../components/TextField.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { openChat } from "../lib/chats.svelte";
  import { screenRequest } from "../lib/nav.svelte";
  import { showToast } from "../lib/toast.svelte";
  import type { Bot, BotMemory, BotTask, BotsState, ChatMessage } from "../lib/api/bindings";

  let bots = $state<Bot[]>([]);
  let templates = $state<BotsState["templates"]>([]);
  let tasks = $state<BotTask[]>([]);
  let loading = $state(true);
  let errorMsg = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let goatbotEnabled = $state(false);
  let goatbotStatus = $state("");

  // The selected bot's chat + memory + tasks
  let selected = $state<Bot | null>(null);
  let threadId = $state<string | null>(null);
  let messages = $state<ChatMessage[]>([]);
  let chatInput = $state("");
  let answering = $state(false);
  let memory = $state<BotMemory>({ this_bot: "", all_bots: "" });
  let memoryScope = $state<"this" | "all">("this");
  let memoryDraft = $state("");

  // Editor + task forms
  let editing = $state<Bot | null>(null);
  let editorOpen = $state(false);
  let formName = $state("");
  let formInstructions = $state("");
  let formModel = $state("");
  let formColor = $state("#f59e0b");
  let formTools = $state("");
  let formFirst = $state("");
  let saving = $state(false);
  let pendingDelete = $state<Bot | null>(null);
  let showImport = $state(false);
  let importText = $state("");
  let taskTitle = $state("");
  let taskBody = $state("");
  let runningTask = $state<string | null>(null);

  const COLORS = ["#f59e0b", "#22c55e", "#3b82f6", "#a855f7", "#ec4899", "#14b8a6"];
  const visibleBots = $derived(bots.filter((b) => !b.hidden && !b.deleted));
  const hiddenBots = $derived(bots.filter((b) => b.hidden && !b.deleted));
  const deletedBots = $derived(bots.filter((b) => b.deleted));
  const selectedTasks = $derived(tasks.filter((t) => selected && t.bot_id === selected.id));
  const needsYou = $derived(tasks.filter((t) => t.status === "needs_you"));

  const load = async () => {
    try {
      const state = await api.botsList();
      bots = state.bots;
      templates = state.templates;
      tasks = await api.botTasksList();
      const settings = await api.getGoatBot();
      goatbotEnabled = settings.enabled;
      goatbotStatus = settings.status_message;
      errorMsg = null;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      loading = false;
    }
  };

  onMount(() => void load());

  const selectBot = async (bot: Bot) => {
    selected = bot;
    threadId = null;
    messages = [];
    try {
      const opened = await api.botOpenThread(bot.id);
      threadId = opened.thread_id;
      messages = await api.loadChatThread(opened.thread_id);
      memory = await api.botMemoryGet(bot.id);
      memoryDraft = memory.this_bot;
      memoryScope = "this";
    } catch (e: unknown) {
      showToast(`The bot chat could not be opened: ${errorMessage(e)}`, "error");
    }
  };

  const sendToBot = async () => {
    if (!selected || !threadId || !chatInput.trim() || answering) return;
    const text = chatInput.trim();
    chatInput = "";
    answering = true;
    try {
      const { answer } = await api.botReply(selected.id, threadId, text);
      messages = await api.loadChatThread(threadId);
      if (!answer) showToast("The bot answered with nothing.", "error");
    } catch (e: unknown) {
      showToast(`The bot could not answer: ${errorMessage(e)}`, "error");
    } finally {
      answering = false;
    }
  };

  const openInChat = async () => {
    if (!selected || !threadId) return;
    openChat({ id: threadId, title: selected.name, created_at: Date.now(), updated_at: Date.now(), message_count: messages.length, folder: null });
    screenRequest.screen = "chat";
    screenRequest.tick += 1;
  };

  const openNew = () => {
    editing = null;
    editorOpen = true;
    formName = "";
    formInstructions = "";
    formModel = "";
    formColor = COLORS[0];
    formTools = "";
    formFirst = "";
  };

  const openEdit = (bot: Bot) => {
    editing = bot;
    editorOpen = true;
    formName = bot.name;
    formInstructions = bot.instructions;
    formModel = bot.model ?? "";
    formColor = bot.color;
    formTools = bot.tools.join(", ");
    formFirst = bot.first_message;
  };

  const saveBot = async () => {
    saving = true;
    try {
      const state = await api.botSave({
        ...(editing ? { id: editing.id } : {}),
        name: formName,
        instructions: formInstructions,
        model: formModel.trim() || null,
        color: formColor,
        tools: formTools.split(",").map((t) => t.trim()).filter(Boolean),
        first_message: formFirst,
      });
      bots = state.bots;
      editing = null;
      editorOpen = false;
      notice = "Bot saved.";
    } catch (e: unknown) {
      showToast(`The bot could not be saved: ${errorMessage(e)}`, "error");
    } finally {
      saving = false;
    }
  };

  const fromTemplate = async (templateId: string) => {
    try {
      const state = await api.botFromTemplate(templateId);
      bots = state.bots;
      notice = "Bot created from the template — edit its instructions to fit.";
    } catch (e: unknown) {
      showToast(`The template bot could not be created: ${errorMessage(e)}`, "error");
    }
  };

  const setHidden = async (bot: Bot, hidden: boolean) => {
    bots = (await api.botHide(bot.id, hidden)).bots;
  };

  const removeBot = async () => {
    if (!pendingDelete) return;
    bots = (await api.botDelete(pendingDelete.id)).bots;
    if (selected?.id === pendingDelete.id) selected = null;
    pendingDelete = null;
  };

  const restoreBot = async (bot: Bot) => {
    bots = (await api.botRestore(bot.id)).bots;
  };

  const exportBot = async (bot: Bot) => {
    try {
      const pkg = await api.botPackageExport(bot.id);
      const blob = new Blob([JSON.stringify(pkg, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${bot.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.localaide-bot.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e: unknown) {
      showToast(`The bot package could not be exported: ${errorMessage(e)}`, "error");
    }
  };

  const importBot = async () => {
    try {
      const pkg = JSON.parse(importText);
      bots = (await api.botPackageImport(pkg)).bots;
      showImport = false;
      importText = "";
      notice = "Bot imported.";
    } catch (e: unknown) {
      showToast(`That is not a bot package: ${errorMessage(e)}`, "error");
    }
  };

  const saveMemory = async () => {
    if (!selected) return;
    memory = await api.botMemoryWrite(selected.id, memoryScope, memoryDraft);
    notice = memoryScope === "all" ? "Saved for all bots." : "Saved for this bot.";
  };

  const forgetMemory = async () => {
    if (!selected) return;
    memory = await api.botMemoryForget(selected.id, memoryScope);
    memoryDraft = "";
    notice = memoryScope === "all" ? "Forgot the shared bot memory." : "Forgot this bot's memory.";
  };

  const switchMemoryScope = (scope: "this" | "all") => {
    memoryScope = scope;
    memoryDraft = scope === "all" ? memory.all_bots : memory.this_bot;
  };

  const createTask = async () => {
    if (!selected || !taskTitle.trim()) return;
    tasks = await api.botTaskCreate({ bot_id: selected.id, title: taskTitle, body: taskBody });
    taskTitle = "";
    taskBody = "";
  };

  const setTask = async (task: BotTask, patch: { status?: BotTask["status"]; pinned?: boolean }) => {
    tasks = await api.botTaskSet({ id: task.id, ...patch });
  };

  const snoozeTask = async (task: BotTask, hours: number) => {
    tasks = await api.botTaskSnooze(task.id, Math.floor(Date.now() / 1000) + hours * 3600);
  };

  const retryTask = async (task: BotTask) => {
    runningTask = task.id;
    try {
      const { task: updated, answer } = await api.botTaskRetry(task.id);
      tasks = tasks.map((t) => (t.id === updated.id ? updated : t));
      if (updated.status === "needs_you") showToast("The bot needs you on this task — read its answer.", "error");
      else if (!answer) showToast("The bot ran the task with no answer.", "error");
    } catch (e: unknown) {
      showToast(`The task could not run: ${errorMessage(e)}`, "error");
    } finally {
      runningTask = null;
    }
  };

  const taskStatusLabel = (task: BotTask): string =>
    task.status === "needs_you" ? "Needs you" : task.status === "snoozed" ? "Snoozed" : task.status === "done" ? "Done" : task.status === "read" ? "Read" : "Open";
</script>

<PageHeader title="Bots" description="Standing conversations that answer and spawn task threads. The main bot is switched on in Settings → GoatBot; member bots live here." />

{#if errorMsg}<ErrorBanner message={errorMsg} onDismiss={() => (errorMsg = null)} />{/if}
{#if notice}<p class="mt-3 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-200">{notice}</p>{/if}

{#if !goatbotEnabled}
  <p class="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
    The bot is switched off in Settings → GoatBot. Bots below still keep their roster, memory and tasks, but none of them answer until it is on.
    {#if goatbotStatus}<span class="text-amber-300/80">Status: {goatbotStatus}</span>{/if}
  </p>
{/if}

{#if loading}
  <p class="mt-6 text-sm text-ink-400">Loading bots…</p>
{:else}
  {#if needsYou.length > 0}
    <section class="mt-4 rounded-xl border border-red-500/40 bg-red-500/5 p-4" aria-label="Needs you">
      <h2 class="text-sm font-semibold text-red-300">Needs you ({needsYou.length})</h2>
      <ul class="mt-2 space-y-1">
        {#each needsYou as task (task.id)}
          <li class="text-sm text-ink-200">
            <button class="underline decoration-ink-600 underline-offset-2" onclick={() => { const b = bots.find((x) => x.id === task.bot_id); if (b) void selectBot(b); }}>
              {task.title}
            </button>
            <span class="text-ink-500"> — {bots.find((x) => x.id === task.bot_id)?.name ?? "a bot"}</span>
          </li>
        {/each}
      </ul>
    </section>
  {/if}

  <div class="mt-4 grid gap-4 lg:grid-cols-[280px_1fr]">
    <!-- Roster -->
    <section class="rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Bot roster">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold text-ink-100">Bots</h2>
        <Button variant="primary" onclick={openNew}>New bot</Button>
      </div>
      {#if visibleBots.length === 0}
        <EmptyState title="No bots yet" description="Start from a template below, or make a blank bot." />
      {:else}
        <ul class="mt-3 space-y-1">
          {#each visibleBots as bot (bot.id)}
            <li>
              <button
                onclick={() => void selectBot(bot)}
                class={`flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm ${selected?.id === bot.id ? "bg-veil/8 text-ink-50" : "text-ink-300 hover:bg-veil/5"}`}
              >
                <span class="h-3 w-3 shrink-0 rounded-full" style={`background: ${bot.color}`}></span>
                <span class="min-w-0 flex-1 truncate">{bot.name}</span>
                {#if tasks.some((t) => t.bot_id === bot.id && t.status === "needs_you")}
                  <span class="rounded-full bg-red-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-red-300">Needs you</span>
                {/if}
              </button>
            </li>
          {/each}
        </ul>
      {/if}

      <h3 class="mt-5 text-xs font-semibold uppercase tracking-wide text-ink-500">From a template</h3>
      <ul class="mt-2 space-y-1">
        {#each templates as t (t.id)}
          <li class="flex items-center justify-between gap-2 rounded-lg border border-ink-800 px-2 py-1.5">
            <span class="min-w-0">
              <span class="block truncate text-sm text-ink-200">{t.name}</span>
              <span class="block truncate text-xs text-ink-500">{t.purpose}</span>
            </span>
            <Button onclick={() => void fromTemplate(t.id)}>Add</Button>
          </li>
        {/each}
      </ul>
      <div class="mt-4 flex gap-2">
        <Button onclick={() => (showImport = !showImport)}>Import package</Button>
      </div>
      {#if showImport}
        <div class="mt-2 space-y-2">
          <textarea aria-label="Bot package JSON"
            class="w-full rounded-lg border border-ink-700 bg-ink-950 p-2 font-mono text-xs text-ink-200"
            rows="5"
            placeholder="Paste a .localaide-bot.json package here…"
            bind:value={importText}
          ></textarea>
          <Button variant="primary" disabled={!importText.trim()} onclick={() => void importBot()}>Import bot</Button>
        </div>
      {/if}

      {#if hiddenBots.length > 0}
        <h3 class="mt-5 text-xs font-semibold uppercase tracking-wide text-ink-500">Hidden bots</h3>
        <ul class="mt-2 space-y-1">
          {#each hiddenBots as bot (bot.id)}
            <li class="flex items-center justify-between gap-2 text-sm text-ink-400">
              <span class="truncate">{bot.name}</span>
              <Button onclick={() => void setHidden(bot, false)}>Show</Button>
            </li>
          {/each}
        </ul>
      {/if}
      {#if deletedBots.length > 0}
        <h3 class="mt-5 text-xs font-semibold uppercase tracking-wide text-ink-500">Deleted bots</h3>
        <ul class="mt-2 space-y-1">
          {#each deletedBots as bot (bot.id)}
            <li class="flex items-center justify-between gap-2 text-sm text-ink-400">
              <span class="truncate">{bot.name}</span>
              <Button onclick={() => void restoreBot(bot)}>Restore</Button>
            </li>
          {/each}
        </ul>
      {/if}
    </section>

    <!-- Selected bot -->
    <section class="min-w-0 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Selected bot">
      {#if !selected}
        <EmptyState title="Pick a bot" description="Choose one from the roster to chat with it, edit it, read its memory, or work its tasks." />
      {:else}
        <div class="flex flex-wrap items-center gap-2">
          <span class="h-3.5 w-3.5 rounded-full" style={`background: ${selected.color}`}></span>
          <h2 class="text-base font-semibold text-ink-50">{selected.name}</h2>
          <span class="text-xs text-ink-500">{selected.model ?? "Chat model"}{selected.tools.length ? ` · tools: ${selected.tools.join(", ")}` : ""}</span>
          <span class="flex-1"></span>
          <Button onclick={() => openEdit(selected!)}>Edit</Button>
          <Button onclick={() => void exportBot(selected!)}>Share</Button>
          <Button onclick={() => void setHidden(selected!, true)}>Hide</Button>
          <Button onclick={() => (pendingDelete = selected!)}>Delete</Button>
        </div>
        <p class="mt-2 text-sm text-ink-300">{selected.instructions || "No instructions yet — edit the bot to tell it what it does."}</p>

        <!-- Chat -->
        <div class="mt-4 rounded-lg border border-ink-800 bg-ink-950 p-3">
          <div class="flex items-center justify-between">
            <h3 class="text-xs font-semibold uppercase tracking-wide text-ink-500">Conversation</h3>
            <Button onclick={() => void openInChat()}>Open in chat</Button>
          </div>
          <div class="mt-2 max-h-72 space-y-2 overflow-y-auto">
            {#each messages as m (m.ts + m.role + (m.content ?? "").slice(0, 24))}
              <p class={`rounded-lg px-2 py-1.5 text-sm ${m.role === "user" ? "bg-veil/5 text-ink-100" : "bg-ink-900 text-ink-200"}`}>
                <span class="font-semibold">{m.role === "user" ? "You" : selected.name}: </span>{m.content}
              </p>
            {/each}
            {#if messages.length === 0}<p class="text-sm text-ink-500">No messages yet — say hello below.</p>{/if}
          </div>
          <div class="mt-2 flex gap-2">
            <input
              class="min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100"
              placeholder={`Message ${selected.name}…`}
              bind:value={chatInput}
              onkeydown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void sendToBot(); } }}
            />
            <Button variant="primary" disabled={answering || !chatInput.trim()} onclick={() => void sendToBot()}>{answering ? "Answering…" : "Send"}</Button>
          </div>
        </div>

        <!-- Memory -->
        <div class="mt-4 rounded-lg border border-ink-800 bg-ink-950 p-3">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-ink-500">Bot memory</h3>
          <div class="mt-2 flex gap-2" role="tablist" aria-label="Bot memory scope">
            <Button variant={memoryScope === "this" ? "primary" : undefined} onclick={() => switchMemoryScope("this")}>This bot</Button>
            <Button variant={memoryScope === "all" ? "primary" : undefined} onclick={() => switchMemoryScope("all")}>All bots</Button>
          </div>
          <textarea aria-label="Bot memory"
            class="mt-2 w-full rounded-lg border border-ink-700 bg-ink-900 p-2 text-sm text-ink-200"
            rows="4"
            placeholder={memoryScope === "all" ? "Things every bot should remember…" : `Things ${selected.name} should remember…`}
            bind:value={memoryDraft}
          ></textarea>
          <div class="mt-2 flex gap-2">
            <Button variant="primary" onclick={() => void saveMemory()}>Save memory</Button>
            <Button onclick={() => void forgetMemory()}>Ask to forget</Button>
          </div>
        </div>

        <!-- Tasks -->
        <div class="mt-4 rounded-lg border border-ink-800 bg-ink-950 p-3">
          <h3 class="text-xs font-semibold uppercase tracking-wide text-ink-500">Work ({selectedTasks.length})</h3>
          <div class="mt-2 flex flex-col gap-2 sm:flex-row">
            <input aria-label="Task title" class="min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100" placeholder="New task title…" bind:value={taskTitle} />
            <input aria-label="Task details" class="min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm text-ink-100" placeholder="What should the bot do? (optional)" bind:value={taskBody} />
            <Button variant="primary" disabled={!taskTitle.trim()} onclick={() => void createTask()}>Add task</Button>
          </div>
          {#if selectedTasks.length === 0}
            <p class="mt-2 text-sm text-ink-500">No tasks yet. A task is work the bot does in its own thread.</p>
          {:else}
            <ul class="mt-2 space-y-2">
              {#each selectedTasks as task (task.id)}
                <li class={`rounded-lg border p-2 ${task.status === "needs_you" ? "border-red-500/50" : "border-ink-800"}`}>
                  <div class="flex flex-wrap items-center gap-2">
                    <span class="text-sm font-medium text-ink-100">{task.title}</span>
                    {#if task.pinned}<Icon name="pin" class="h-3.5 w-3.5 text-ink-400" />{/if}
                    <span class={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${task.status === "needs_you" ? "bg-red-500/20 text-red-300" : task.status === "done" ? "bg-green-500/20 text-green-300" : "bg-veil/5 text-ink-300"}`}>{taskStatusLabel(task)}</span>
                    <span class="text-xs text-ink-500">attempts: {task.attempts}</span>
                    <span class="flex-1"></span>
                    <Button onclick={() => void setTask(task, { pinned: !task.pinned })}>{task.pinned ? "Unpin" : "Pin"}</Button>
                    <Button onclick={() => void setTask(task, { status: task.status === "done" ? "open" : "done" })}>{task.status === "done" ? "Reopen" : "Done"}</Button>
                    <Button onclick={() => void setTask(task, { status: "read" })}>Read</Button>
                    <Button onclick={() => void snoozeTask(task, 1)}>Snooze 1h</Button>
                    <Button onclick={() => void snoozeTask(task, 24)}>Tomorrow</Button>
                    <Button variant="primary" disabled={runningTask === task.id} onclick={() => void retryTask(task)}>{runningTask === task.id ? "Running…" : "Retry"}</Button>
                  </div>
                  {#if task.body}<p class="mt-1 text-sm text-ink-400">{task.body}</p>{/if}
                  {#if task.last_answer}<p class="mt-1 rounded bg-ink-900 px-2 py-1 text-sm text-ink-300">{task.last_answer.slice(0, 500)}</p>{/if}
                  {#if task.thread_id}
                    <button
                      class="mt-1 text-xs text-ink-400 underline decoration-ink-600 underline-offset-2"
                      onclick={() => { openChat({ id: task.thread_id!, title: task.title, created_at: Date.now(), updated_at: Date.now(), message_count: 0, folder: null }); screenRequest.screen = "chat"; screenRequest.tick += 1; }}
                    >Open task thread</button>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}
        </div>
      {/if}
    </section>
  </div>
{/if}

{#if editorOpen}
  <!-- Editor: shown when New bot was clicked or a bot is being edited. -->
  <section class="mt-4 rounded-xl border border-ink-700 bg-ink-900 p-4" aria-label="Edit bot">
    <h2 class="text-sm font-semibold text-ink-100">{editing ? `Edit ${editing.name}` : "New bot"}</h2>
    <div class="mt-3 grid gap-3 sm:grid-cols-2">
      <TextField label="Name" bind:value={formName} placeholder="e.g. Release bot" />
      <TextField label="Model (empty = the chat model)" bind:value={formModel} placeholder="e.g. gpt-5-mini" />
      <TextField label="First message" bind:value={formFirst} placeholder="What the bot says first" />
      <TextField label="Tools (comma list, empty = none)" bind:value={formTools} placeholder="e.g. read_file, web_search" />
    </div>
    <label class="mt-3 block text-sm text-ink-300">Instructions
      <textarea class="mt-1 w-full rounded-lg border border-ink-700 bg-ink-950 p-2 text-sm text-ink-200" rows="4" bind:value={formInstructions} placeholder="What this bot does, and how it should answer."></textarea>
    </label>
    <div class="mt-3 flex items-center gap-2">
      <span class="text-sm text-ink-400">Colour:</span>
      {#each COLORS as c (c)}
        <button
          type="button"
          aria-label={`Colour ${c}`}
          class={`h-6 w-6 rounded-full ${formColor === c ? "ring-2 ring-ink-100 ring-offset-2 ring-offset-ink-900" : ""}`}
          style={`background: ${c}`}
          onclick={() => (formColor = c)}
        ></button>
      {/each}
      <span class="flex-1"></span>
      <Button onclick={() => { editing = null; editorOpen = false; formName = ""; formInstructions = ""; }}>Cancel</Button>
      <Button variant="primary" disabled={saving || !formName.trim()} onclick={() => void saveBot()}>{saving ? "Saving…" : "Save bot"}</Button>
    </div>
  </section>
{/if}

{#if pendingDelete}
  <ConfirmDialog
    title={`Delete ${pendingDelete.name}?`}
    message="The bot moves to Deleted bots, where it can be restored. Its tasks and memory stay put."
    confirmLabel="Delete bot"
    onConfirm={() => void removeBot()}
    onCancel={() => (pendingDelete = null)}
  />
{/if}
