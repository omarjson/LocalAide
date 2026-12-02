<script lang="ts">
  // The running-goal bar above the composer: the goal title, how many
  // tokens it has used and how long it has been running, with Pause /
  // Resume, Edit and Exit. Exit asks for confirmation before deleting.
  import { onDestroy } from "svelte";
  import Button from "./Button.svelte";
  import Icon from "./Icon.svelte";
  import type { Goal } from "../lib/api/bindings";
  import { formatElapsed, formatTokens } from "../lib/goalBar";

  interface Props {
    goal: Goal;
    tokensUsed: number;
    /** Epoch ms the run started; the bar ticks its own elapsed clock. */
    startedAt: number;
    /** A turn is in flight right now. */
    running: boolean;
    /** One-line run state, e.g. "Running the next step…" or "Paused by you." */
    status: string;
    onPause: () => void;
    onResume: () => void;
    onSaveEdit: (objective: string, budget: number) => void;
    onExit: () => void;
  }

  let { goal, tokensUsed, startedAt, running, status, onPause, onResume, onSaveEdit, onExit }: Props = $props();

  let now = $state(Date.now());
  let editing = $state(false);
  let editObjective = $state("");
  let editBudget = $state(0);
  const elapsed = $derived(formatElapsed(now - startedAt));

  const tick = setInterval(() => {
    now = Date.now();
  }, 1000);
  onDestroy(() => clearInterval(tick));

  const startEdit = () => {
    editObjective = goal.objective;
    editBudget = goal.budget;
    editing = true;
  };
  const saveEdit = () => {
    if (!editObjective.trim()) return;
    onSaveEdit(editObjective.trim(), Math.max(0, Math.round(editBudget)));
    editing = false;
  };
</script>

<div class="mx-auto w-full max-w-2xl" role="region" aria-label="Running goal">
  <div class="mb-2 flex items-center gap-2 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2">
    <Icon name="target" class="h-4 w-4 shrink-0 text-ember-400" />
    <div class="min-w-0 flex-1">
      <p class="truncate text-sm font-semibold text-ink-50" title={goal.objective}>{goal.objective}</p>
      <p class="truncate text-xs text-ink-400" role="status">
        {status} · {formatTokens(tokensUsed)} · {elapsed} · {goal.budget} {goal.budget === 1 ? "step" : "steps"} left
      </p>
    </div>
    <div class="flex shrink-0 items-center gap-1.5">
      {#if running}
        <Button variant="secondary" onclick={onPause}>Pause</Button>
      {:else}
        <Button variant="secondary" onclick={onResume}>Resume</Button>
      {/if}
      <Button variant="secondary" onclick={startEdit}>Edit</Button>
      <Button variant="subtle" onclick={onExit}>Exit</Button>
    </div>
  </div>
  {#if editing}
    <div class="mb-2 rounded-lg border border-ink-700 bg-ink-900 p-3">
      <label class="text-sm text-ink-400">Goal
        <input
          bind:value={editObjective}
          aria-label="Goal objective"
          class="mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge"
        />
      </label>
      <label class="mt-2 block text-sm text-ink-400">Steps left
        <input
          type="number"
          min="0"
          max="10000"
          bind:value={editBudget}
          aria-label="Steps left"
          class="mt-1 h-10 w-32 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm tabular-nums text-ink-100 outline-none focus:border-edge"
        />
      </label>
      <div class="mt-3 flex justify-end gap-2">
        <Button variant="subtle" onclick={() => (editing = false)}>Cancel</Button>
        <Button variant="primary" disabled={!editObjective.trim()} onclick={saveEdit}>Save</Button>
      </div>
    </div>
  {/if}
</div>
