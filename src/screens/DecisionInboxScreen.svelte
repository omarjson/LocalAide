<script lang="ts">
  // The decision inbox: everything waiting on the user, in one place.
  // Live tool approvals come from the chat loop (approving here resolves
  // the same waiting turn as approving in chat); questions the model asked
  // with ask_user, durable decisions and handoffs from subagents and
  // parent threads are stored, and answering one appends the answer to its
  // thread as a user message, so the next turn sees it. It does not resume
  // a turn that already moved on. Routing and quiet hours come from
  // Settings → Decision inbox, and are shown here, not re-decided.
  import { onMount } from "svelte";
  import Button from "../components/Button.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import ErrorBanner from "../components/ErrorBanner.svelte";
  import PageHeader from "../components/PageHeader.svelte";
  import StatusBadge from "../components/StatusBadge.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type { DecisionItem, DecisionList, PendingApproval } from "../lib/api/bindings";

  let data = $state<DecisionList | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);
  let answers = $state<Record<string, string>>({});

  // New-item composer
  let showComposer = $state(false);
  let newKind = $state("decision");
  let newTitle = $state("");
  let newDetail = $state("");
  let newOptions = $state("");
  let newSource = $state("");
  let newRoutedTo = $state("");
  let newDeadline = $state("");

  const pending = $derived(data?.items.filter((i) => i.status === "pending") ?? []);
  const answered = $derived(data?.items.filter((i) => i.status === "answered") ?? []);
  const approvals = $derived(data?.approvals ?? []);
  const quietNow = $derived(data?.quiet_now ?? false);

  const load = async (quiet = false) => {
    try {
      data = await api.decisionList();
      if (!quiet) loading = false;
    } catch (e: unknown) {
      error = errorMessage(e);
      loading = false;
    }
  };

  onMount(() => {
    void load();
    const timer = setInterval(() => void load(true), 10_000);
    return () => clearInterval(timer);
  });

  const answerApproval = async (approval: PendingApproval, decision: "approve" | "deny") => {
    busy = true;
    error = null;
    try {
      const out = await api.decisionAnswerApproval(approval.approval_id, decision);
      notice = out.ok ? `“${approval.title}” ${decision === "approve" ? "approved" : "rejected"}.` : "That approval already went away — the turn moved on.";
      await load(true);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const answerItem = async (item: DecisionItem, answer: string) => {
    if (!answer.trim()) return;
    busy = true;
    error = null;
    try {
      await api.decisionAnswer(item.id, answer.trim());
      notice = `Answered “${item.title}” — the answer went into its thread as your message.`;
      answers = { ...answers, [item.id]: "" };
      await load(true);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const createItem = async () => {
    if (!newTitle.trim()) return;
    busy = true;
    error = null;
    try {
      const deadline = newDeadline ? Math.floor(new Date(newDeadline).getTime() / 1000) : null;
      await api.decisionCreate({
        kind: newKind,
        title: newTitle.trim(),
        detail: newDetail.trim(),
        options: newOptions.split(",").map((o) => o.trim()).filter(Boolean),
        source: newSource.trim() || null,
        routed_to: newKind === "handoff" && (newRoutedTo === "parent" || newRoutedTo === "person") ? newRoutedTo : null,
        deadline_at: deadline && deadline > 0 ? deadline : null,
      });
      notice = "Added to the inbox.";
      showComposer = false;
      newTitle = ""; newDetail = ""; newOptions = ""; newSource = ""; newRoutedTo = ""; newDeadline = "";
      await load(true);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const clearAnswered = async () => {
    busy = true;
    error = null;
    try {
      await api.decisionClearAnswered();
      notice = "Answered history cleared.";
      await load(true);
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const openSettings = () => {
    screenRequest.screen = "settings";
    screenRequest.tick += 1;
  };

  const kindLabel = (kind: string) =>
    kind === "approval" ? "Tool approval" : kind === "user_input" ? "Question" : kind === "decision" ? "Decision" : "Handoff";
  const kindTone = (kind: string) => (kind === "approval" ? "warn" : kind === "handoff" ? "warn" : "ok") as "warn" | "ok";
  const deadlineLabel = (at: number | null) => {
    if (!at) return null;
    const date = new Date(at * 1000);
    const soon = at * 1000 - Date.now() < 60 * 60 * 1000;
    return `${soon ? "Due soon: " : "Due "}${date.toLocaleString()}`;
  };
  const inputCls = "mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge";
</script>

<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6">
  <PageHeader title="Decision inbox" description="Everything waiting on your call — tool approvals, the agent's questions, durable decisions and handoffs from subagents." />
  {#if error}<div class="mb-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mb-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  {#if data?.prefs}
    <div class="mb-6 flex flex-wrap items-center gap-2 text-sm text-ink-400">
      <span>Decisions route to <strong class="text-ink-200">{data.prefs.route_to === "chat" ? "the chat" : "notifications"}</strong>.</span>
      {#if quietNow}<StatusBadge label={`Quiet hours — notifications held until ${data.prefs.quiet_end}`} tone="idle" />{/if}
      <Button variant="subtle" onclick={openSettings}>Inbox settings</Button>
      <span class="flex-1"></span>
      <Button variant="secondary" disabled={busy} onclick={() => (showComposer = !showComposer)}>New decision</Button>
    </div>
  {/if}

  {#if showComposer}
    <div class="mb-6 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <h2 class="font-semibold text-ink-50">Record a question, decision or handoff</h2>
      <p class="mt-1 text-sm text-ink-400">For a decision delegated from a subagent or a parent thread, pick Handoff and say where the answer goes.</p>
      <div class="mt-3 grid gap-3 sm:grid-cols-2">
        <label class="text-sm text-ink-400">Kind
          <select bind:value={newKind} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
            <option value="user_input">Question</option>
            <option value="decision">Durable decision</option>
            <option value="handoff">Approval handoff</option>
          </select>
        </label>
        <label class="text-sm text-ink-400">From (subagent or thread)
          <input bind:value={newSource} placeholder="e.g. subagent title, or a thread" class={inputCls} />
        </label>
        <label class="text-sm text-ink-400 sm:col-span-2">Title
          <input bind:value={newTitle} placeholder="What needs your call?" class={inputCls} />
        </label>
        <label class="text-sm text-ink-400 sm:col-span-2">Detail
          <textarea bind:value={newDetail} rows={2} placeholder="Context the answer needs" class={`${inputCls} h-auto py-2`}></textarea>
        </label>
        <label class="text-sm text-ink-400">Options (comma-separated)
          <input bind:value={newOptions} placeholder="Yes, No, Later" class={inputCls} />
        </label>
        <label class="text-sm text-ink-400">Deadline (optional)
          <input type="datetime-local" bind:value={newDeadline} class={inputCls} />
        </label>
        {#if newKind === "handoff"}
          <label class="text-sm text-ink-400">Answer goes to
            <select bind:value={newRoutedTo} class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
              <option value="">Undecided</option>
              <option value="parent">Parent thread</option>
              <option value="person">The person (you)</option>
            </select>
          </label>
        {/if}
      </div>
      <div class="mt-4 flex justify-end gap-2">
        <Button variant="subtle" onclick={() => (showComposer = false)}>Cancel</Button>
        <Button variant="primary" disabled={busy || !newTitle.trim()} onclick={() => void createItem()}>Add to inbox</Button>
      </div>
    </div>
  {/if}

  {#if loading}
    <div class="skeleton h-24"></div>
  {:else if approvals.length === 0 && pending.length === 0 && answered.length === 0}
    <EmptyState icon="inbox" title="Nothing waiting on you" description="Tool approvals show up here while a turn waits, and the agent's questions, durable decisions and handoffs wait here until you answer them." />
  {:else}
    {#if approvals.length > 0}
      <section aria-label="Tool approvals">
        <h2 class="text-[15px] font-semibold text-ink-50">Tool approvals waiting now ({approvals.length})</h2>
        <div class="mt-2 space-y-2">
          {#each approvals as approval (approval.approval_id)}
            <div class="rounded-lg border border-amber-700/60 bg-ink-900 p-4">
              <div class="flex flex-wrap items-center gap-2">
                <StatusBadge label="Tool approval" tone="warn" dot />
                <span class="text-sm font-semibold text-ink-100">{approval.title}</span>
              </div>
              {#if approval.detail}<p class="mt-1 font-mono text-sm text-ink-300">{approval.detail}</p>{/if}
              {#if approval.preview}<p class="mt-1 truncate font-mono text-xs text-ink-500">{approval.preview}</p>{/if}
              <div class="mt-3 flex gap-2">
                <Button variant="primary" disabled={busy} onclick={() => void answerApproval(approval, "approve")}>Approve</Button>
                <Button variant="danger" disabled={busy} onclick={() => void answerApproval(approval, "deny")}>Reject</Button>
              </div>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    {#if pending.length > 0}
      <section class="mt-8" aria-label="Waiting decisions">
        <h2 class="text-[15px] font-semibold text-ink-50">Waiting on you ({pending.length})</h2>
        <div class="mt-2 space-y-2">
          {#each pending as item (item.id)}
            <div class="rounded-lg border border-ink-700 bg-ink-900 p-4">
              <div class="flex flex-wrap items-center gap-2">
                <StatusBadge label={kindLabel(item.kind)} tone={kindTone(item.kind)} />
                {#if item.routed_to}<StatusBadge label={item.routed_to === "parent" ? "Routes to parent thread" : "Routes to you"} tone="idle" />{/if}
                {#if deadlineLabel(item.deadline_at)}<span class="text-xs text-amber-300">{deadlineLabel(item.deadline_at)}</span>{/if}
                <span class="text-sm font-semibold text-ink-100">{item.title}</span>
              </div>
              {#if item.detail}<p class="mt-2 whitespace-pre-wrap text-sm leading-6 text-ink-300">{item.detail}</p>{/if}
              {#if item.source}<p class="mt-1 text-xs text-ink-500">From {item.source}{item.thread_id ? ` · thread ${item.thread_id}` : ""}</p>{/if}
              {#if item.options.length > 0}
                <div class="mt-3 flex flex-wrap gap-2">
                  {#each item.options as option (option)}
                    <Button variant="secondary" disabled={busy} onclick={() => void answerItem(item, option)}>{option}</Button>
                  {/each}
                </div>
              {/if}
              <div class="mt-3 flex gap-2">
                <input aria-label={`Answer for ${item.title}`} bind:value={answers[item.id]} placeholder={item.options.length > 0 ? "Or write your own answer…" : "Write your answer…"} class={`${inputCls} mt-0 flex-1`} />
                <Button variant="primary" disabled={busy || !(answers[item.id] ?? "").trim()} onclick={() => void answerItem(item, answers[item.id] ?? "")}>Answer</Button>
              </div>
              <p class="mt-2 text-xs text-ink-500">Answering here puts the answer into the thread as your message, so the agent sees it next turn.</p>
            </div>
          {/each}
        </div>
      </section>
    {/if}

    {#if answered.length > 0}
      <section class="mt-8" aria-label="Answered">
        <div class="flex items-center justify-between">
          <h2 class="text-[15px] font-semibold text-ink-50">Answered ({answered.length})</h2>
          <Button variant="subtle" disabled={busy} onclick={() => void clearAnswered()}>Clear answered</Button>
        </div>
        <div class="mt-2 space-y-2">
          {#each answered as item (item.id)}
            <div class="rounded-lg border border-ink-800 bg-ink-900/60 p-4">
              <div class="flex flex-wrap items-center gap-2">
                <StatusBadge label={kindLabel(item.kind)} tone="idle" />
                <span class="text-sm font-semibold text-ink-200">{item.title}</span>
              </div>
              <p class="mt-1 text-sm text-ink-400">Answer: {item.answer}</p>
            </div>
          {/each}
        </div>
      </section>
    {/if}
  {/if}
</div>
