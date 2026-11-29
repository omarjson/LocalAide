<script lang="ts">
  // The chat's model menu: the provider at the top (tap it to switch),
  // that provider's models with a search, and the thinking effort as a
  // slider for the active model (Ctrl+T steps through it).
  import { tick, untrack } from "svelte";
  import { fly } from "svelte/transition";
  import Icon from "./Icon.svelte";
  import { dur, motion } from "../lib/motion";
  import { contextLabel, effortLabel } from "../lib/chatParts";
  import { formatGb } from "../lib/format";
  import { anyFilterOn, isLegacy, isUnavailable, matchesModel, NO_FILTERS, parseFilters, providerKey, providerList, providerModels, sectionOrder, shortName, splitLegacy, type PickerFilters } from "../lib/modelPicker";
  import { recentModels } from "../lib/recentModels";
  import { api } from "../lib/api/client";
  import { requestSettings } from "../lib/nav.svelte";
  import type { DriverStatus } from "../lib/api/bindings";
  import { anyTraitSet, MAX_TOKENS_OPTIONS, NO_TRAITS, SERVICE_TIER_OPTIONS, TEMPERATURE_OPTIONS, maxTokensOptionId, serviceTierOptionId, temperatureOptionId, type ModelTraits } from "../lib/modelTraits";
  import type { ModelChoice, ModelChoices } from "../lib/api/bindings";

  interface Props {
    choices: ModelChoices | null;
    open?: boolean;
    /** A local model is loading or a choice is being applied. */
    busy?: boolean;
    onSelect: (choice: ModelChoice) => void;
    onToggleFavorite: (key: string) => void;
    onRefresh: (providerId: string) => void;
    refreshing?: string | null;
    onManageProviders?: () => void;
    onGetModels?: () => void;
    /** The active model's thinking effort, and the levels it has. */
    effort?: string;
    onEffort?: (effort: string) => void;
    /** The model this chat actually uses, when it overrides the default. */
    activeKey?: string | null;
    /** Picker keys, most recent first, for the Recent section. */
    recentKeys?: string[];
    /** The active model's traits, and the setter for them. */
    traits?: ModelTraits | null;
    onTraits?: (patch: Partial<ModelTraits>) => void;
    /** A started chat is bound to its provider; other providers are disabled. */
    lockedProviderId?: string | null;
    /** The project folder this chat works in, for its per-project default. */
    folderName?: string | null;
    /** The picker key saved as this folder's default, if any. */
    projectDefaultKey?: string | null;
    onSetProjectDefault?: () => void;
    onClearProjectDefault?: () => void;
    /** Called once per open, so the chat can refresh the model list. */
    onOpen?: () => void;
    /** Compare mode picked these models; fan one prompt out to them. */
    onFanout?: (keys: string[]) => void;
  }

  let {
    choices,
    open = $bindable(false),
    busy = false,
    onSelect,
    onToggleFavorite,
    onRefresh,
    refreshing = null,
    onManageProviders,
    onGetModels,
    effort = "auto",
    onEffort,
    activeKey = null,
    recentKeys = [],
    traits = null,
    onTraits,
    lockedProviderId = null,
    folderName = null,
    projectDefaultKey = null,
    onSetProjectDefault,
    onClearProjectDefault,
    onOpen,
    onFanout,
  }: Props = $props();

  const isChatActive = (m: ModelChoice) => (activeKey ? m.key === activeKey : m.active);
  const active = $derived(choices?.models.find(isChatActive) ?? null);
  // The provider whose models are listed; starts at the active model's.
  let viewing = $state<string | null>(null);
  let view = $state<"models" | "providers">("models");
  let query = $state("");
  let cursor = $state(0);
  let searchEl = $state<HTMLInputElement>();
  let rootEl = $state<HTMLDivElement>();
  let listEl = $state<HTMLDivElement>();

  // Capability filters (Thinks, Vision, Free), kept across sessions.
  const FILTERS_KEY = "localaide-picker-filters";
  let filters = $state<PickerFilters>((() => {
    try {
      return parseFilters(localStorage.getItem(FILTERS_KEY));
    } catch {
      return { ...NO_FILTERS };
    }
  })());
  const anyFilter = $derived(anyFilterOn(filters));

  // pickerSections() is the one source of truth for menu order: Starred,
  // On this computer, then enabled providers. Both the provider switcher and
  // the rows follow it, so a model never appears above its own section.
  const sections = $derived(sectionOrder(choices, query, filters));
  const rank = (key: string) => {
    const at = sections.indexOf(key);
    return at < 0 ? sections.length : at;
  };
  const providers = $derived(providerList(choices).slice().sort((a, b) => rank(a.key) - rank(b.key)));

  $effect(() => {
    try {
      localStorage.setItem(FILTERS_KEY, JSON.stringify(filters));
    } catch {
      /* storage unavailable */
    }
  });

  const toggleFilter = (key: keyof PickerFilters) => {
    filters = { ...filters, [key]: !filters[key] };
    cursor = 0;
  };

  const shown = $derived(viewing ?? (active ? providerKey(active) : providers[0]?.key ?? "local"));
  const provider = $derived(providers.find((p) => p.key === shown) ?? null);
  const list = $derived(providerModels(choices, shown, query, filters).slice().sort((a, b) => rank(providerKey(a)) - rank(providerKey(b))));
  // A started chat is bound to its provider: other providers' models are
  // disabled, and search never pulls them in from elsewhere.
  const lockedOut = (m: ModelChoice) => lockedProviderId !== null && providerKey(m) !== lockedProviderId;
  const lockedLabel = $derived(lockedProviderId ? (providers.find((p) => p.key === lockedProviderId)?.label ?? "its provider") : null);
  const elsewhere = $derived(
    query.trim() && list.length === 0 && !lockedProviderId
      ? (choices?.models ?? []).filter((m) => providerKey(m) !== shown && matchesModel(m, query, filters)).slice(0, 8)
      : [],
  );
  // The active model on a not-ready provider stays pinned at the top with
  // its Unavailable badge, instead of vanishing from the picker.
  const pinned = $derived(choices?.models.find(isUnavailable) ?? null);
  // Recently used models, most recent first; only when nothing is searched.
  const recents = $derived(!query.trim() && !anyFilter ? recentModels(choices, recentKeys) : []);
  // Older models collapse under their provider; the active legacy model
  // auto-expands its section when the picker opens.
  const split = $derived(splitLegacy(list));
  let legacyOpen = $state(false);
  const visibleList = $derived(legacyOpen ? [...split.current, ...split.legacy] : split.current);
  // Compare mode: tick models, then fan one prompt out to them.
  let compareOn = $state(false);
  let compareKeys = $state<string[]>([]);
  const toggleCompare = (key: string) => {
    compareKeys = compareKeys.includes(key) ? compareKeys.filter((k) => k !== key) : [...compareKeys, key];
  };

  /** One list row plus the section header above it, if it starts one. */
  interface RowEntry {
    m: ModelChoice;
    header: string | null;
  }
  const entries = $derived.by((): RowEntry[] => {
    const out: RowEntry[] = [];
    const seen = new Set<string>();
    const push = (m: ModelChoice, header: string | null) => {
      if (seen.has(m.key)) return;
      seen.add(m.key);
      out.push({ m, header });
    };
    if (pinned) push(pinned, "Unavailable");
    recents.forEach((m, i) => push(m, i === 0 ? "Recent" : null));
    let sawFav = false;
    let sawPlain = false;
    let sawLegacy = false;
    for (const m of visibleList) {
      let header: string | null = null;
      if (isLegacy(m)) {
        if (!sawLegacy) {
          header = "Older models";
          sawLegacy = true;
        }
      } else if (m.favorite) {
        if (!sawFav) {
          header = "Starred";
          sawFav = true;
        }
      } else if (!sawPlain) {
        header = provider?.label ?? "Models";
        sawPlain = true;
      }
      push(m, header);
    }
    elsewhere.forEach((m, i) => push(m, i === 0 ? "Other providers" : null));
    return out;
  });
  const rows = $derived(entries.map((e) => e.m));

  // The model's own ladder, lowest first. A ladder with "medium" uses it as
  // the default rung (see ChatScreen); the off/on hybrids keep an Auto rung
  // for the template's own default.
  const levels = $derived(
    active && active.efforts.length > 0
      ? active.efforts.includes("medium")
        ? active.efforts
        : ["auto", ...active.efforts.filter((e) => e !== "auto")]
      : [],
  );
  const level = $derived(Math.max(0, levels.indexOf(effort)));

  $effect(() => {
    if (open) {
      untrack(() => {
        view = "models";
        viewing = null;
        // The active legacy model auto-expands its section (GOAT does the same) —
        // before the cursor is placed, so it can land on the active row.
        legacyOpen = !!(active && active.legacy);
        cursor = Math.max(0, entries.findIndex((e) => isChatActive(e.m)));
        compareOn = false;
        compareKeys = [];
      });
      // Refresh the model list for this workspace on open; the chat
      // re-reads the choices and reloads a stale provider's list.
      onOpen?.();
      void loadDrivers();
      void tick().then(() => searchEl?.focus());
    } else {
      query = "";
    }
  });
  $effect(() => {
    if (rows.length === 0) cursor = 0;
    else if (cursor >= rows.length) cursor = rows.length - 1;
  });

  const pick = (m: ModelChoice) => {
    if (lockedOut(m)) return;
    if (compareOn) {
      toggleCompare(m.key);
      return;
    }
    open = false;
    onSelect(m);
  };

  const onKeydown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (view === "providers") {
        view = "models";
        return;
      }
      open = false;
      rootEl?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    } else if (view === "models" && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      const n = rows.length;
      if (n) cursor = (cursor + (e.key === "ArrowDown" ? 1 : n - 1)) % n;
      void tick().then(() => listEl?.querySelector<HTMLElement>(`[data-index="${cursor}"]`)?.scrollIntoView({ block: "nearest" }));
    } else if (view === "models" && e.key === "Enter" && !e.isComposing) {
      e.preventDefault();
      const hit = rows[cursor];
      if (hit) pick(hit);
    }
  };

  const onDocumentPointer = (e: PointerEvent) => {
    if (open && e.target instanceof Node && rootEl && !rootEl.contains(e.target)) open = false;
  };

  const noModels = $derived(!!choices && choices.models.length === 0);

  // Coding-agent drivers (slice 5): detected ones appear in the providers
  // view with their status; undetected ones show as unavailable with the
  // reason. A driver is never a pickable model — it has no chat backend —
  // so its row opens Settings → Coding agents instead of selecting anything.
  let drivers = $state<DriverStatus[] | null>(null);
  const loadDrivers = async () => {
    try {
      drivers = await api.driversStatus();
    } catch {
      drivers = null;
    }
  };
  const chipLabel = $derived(busy ? "Loading…" : active ? active.name : noModels ? "Add a model" : "Choose a model");
  const fill = $derived(levels.length > 1 ? (level / (levels.length - 1)) * 100 : 0);

  // Effort bar pointer handling. The knob's centre runs from one cap's centre
  // to the other (half the capsule height in from each end), so the same
  // geometry maps a press to the nearest rung.
  let effortTrack = $state<HTMLElement | null>(null);
  let effortInput = $state<HTMLInputElement | null>(null);
  let dragging = $state(false);
  const setRung = (index: number) => {
    const next = levels[Math.min(levels.length - 1, Math.max(0, index))];
    if (next && next !== levels[level]) onEffort?.(next);
  };
  const rungAt = (clientX: number): number => {
    if (!effortTrack) return level;
    const rect = effortTrack.getBoundingClientRect();
    const cap = rect.height / 2;
    const span = rect.width - 2 * cap;
    if (span <= 0) return level;
    const at = Math.min(1, Math.max(0, (clientX - rect.left - cap) / span));
    return Math.round(at * (levels.length - 1));
  };
  const effortDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    effortInput?.focus({ preventScroll: true });
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    dragging = true;
    setRung(rungAt(e.clientX));
  };
  const effortMove = (e: PointerEvent) => {
    if (dragging) setRung(rungAt(e.clientX));
  };
  const effortUp = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  };
</script>

<svelte:document onpointerdown={onDocumentPointer} />

<div class="relative min-w-0" bind:this={rootEl}>
  <button type="button" aria-haspopup="dialog" aria-expanded={open} onclick={() => (open = !open)} disabled={!choices} class="model-chip min-w-0" aria-label={`Model: ${chipLabel}${active && levels.length > 0 && effort !== "auto" && !busy ? `, ${effortLabel(effort)} effort` : ""}. Choose the model (Ctrl+Shift+M)`} title="Choose the model (Ctrl+Shift+M)">
    {#if busy}
      <span class="h-3 w-3 animate-spin rounded-full border-2 border-ink-700 border-t-ember-500" aria-hidden="true"></span>
    {:else if active && !active.local}
      <Icon name="cloud" class="h-3.5 w-3.5 text-ink-400" />
    {:else}
      <span class={`h-1.5 w-1.5 shrink-0 rounded-full ${active && choices?.local_loaded ? "bg-emerald-400" : "bg-ink-600"}`} aria-hidden="true"></span>
    {/if}
    <span data-fold-label="model" class="max-w-[12rem] truncate font-medium text-ink-100">{chipLabel}</span>
    {#if active && levels.length > 0 && effort !== "auto" && !busy}<span data-fold-label="effort" class="text-ink-400">{effortLabel(effort)}</span>{/if}
    {#if active?.unavailable}<span class="badge badge-unavail">Unavailable</span>{/if}
    <Icon name="chevron-down" class={`h-3 w-3 shrink-0 text-ink-500 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
  </button>

  {#if open && choices}
<div role="dialog" aria-label="Choose a model" tabindex="-1" onkeydown={onKeydown} class="picker surface-glass" in:fly={{ y: 6, duration: dur(motion.base), easing: motion.enter }}>
      {#if choices.budget_note}
        <p class="border-b border-ink-800 px-3 py-2 text-xs leading-5 text-ink-400" role="status">{choices.budget_note}</p>
      {/if}
      {#if view === "providers"}
        <div class="p-1.5" role="listbox" aria-label="Providers">
          {#each providers as p (p.key)}
            <button type="button" role="option" aria-selected={p.key === shown} disabled={lockedProviderId !== null && p.key !== lockedProviderId} class="prov-row" onclick={() => { viewing = p.key; view = "models"; query = ""; void tick().then(() => searchEl?.focus()); }}>
              <span class="prov-icon"><Icon name={p.key === "local" ? "computer" : p.router ? "plug" : "cloud"} class="h-3.5 w-3.5" /></span>
              <span class="min-w-0 flex-1 truncate text-sm text-ink-100">{p.label}</span>
              {#if p.badge}<span class="badge">{p.badge}</span>{/if}
              <span class="w-4">{#if p.key === shown}<Icon name="check" class="h-4 w-4 text-ink-200" />{/if}</span>
            </button>
          {/each}
        </div>
        {#if drivers}
          <div class="border-t border-ink-800 px-3 pb-1 pt-2 text-xs font-semibold text-ink-500">Coding agents</div>
          <div class="p-1.5 pt-0" role="listbox" aria-label="Coding agents">
            {#each drivers as d (d.id)}
              <button type="button" role="option" aria-selected={false} aria-disabled={!d.available} disabled={!d.available} class="prov-row" title={d.available ? d.protocol : (d.reason ?? "Not installed.")} onclick={() => { open = false; requestSettings("codingagents"); }}>
                <span class="prov-icon"><Icon name="code" class="h-3.5 w-3.5" /></span>
                <span class="min-w-0 flex-1 truncate text-sm text-ink-100">{d.label}</span>
                <span class="badge">{d.available ? (d.auth_status === "not-signed-in" ? "Not signed in" : "Detected") : "Not installed"}</span>
              </button>
            {/each}
          </div>
        {/if}
        <div class="border-t border-ink-800 p-1.5">
          {#if onManageProviders}
            <button type="button" class="prov-row" onclick={() => { open = false; onManageProviders?.(); }}>
              <span class="prov-icon"><Icon name="plus" class="h-3.5 w-3.5" /></span>
              <span class="flex-1 text-sm text-ink-100">Add an online provider</span>
              <span class="badge">API</span>
            </button>
          {/if}
          {#if onGetModels}
            <button type="button" class="prov-row" onclick={() => { open = false; onGetModels?.(); }}>
              <span class="prov-icon"><Icon name="models" class="h-3.5 w-3.5" /></span>
              <span class="flex-1 text-sm text-ink-100">Manage models</span>
            </button>
          {/if}
        </div>
      {:else}
        <button type="button" class="prov-head" disabled={lockedProviderId !== null} onclick={() => (view = "providers")} aria-label={`Provider: ${provider?.label ?? "This computer"}. Change provider`}>
          <span class="prov-icon"><Icon name={shown === "local" ? "computer" : provider?.router ? "plug" : "cloud"} class="h-3.5 w-3.5" /></span>
          <span class="min-w-0 flex-1 truncate text-left text-sm font-semibold text-ink-50">{provider?.label ?? "This computer"}</span>
          {#if provider?.badge}<span class="badge">{provider.badge}</span>{/if}
          <Icon name="chevron-right" class="h-4 w-4 text-ink-500" />
        </button>
        {#if lockedLabel}
          <p class="border-b border-ink-800 px-3 py-2 text-xs leading-5 text-ink-400">This chat continues on {lockedLabel}. Start a new chat to switch provider.</p>
        {/if}

        <div class="flex items-center gap-2 px-3 pb-1 pt-2.5">
          <span class="text-xs font-semibold text-ink-500">Models</span>
          <span class="flex min-w-0 flex-1 items-center gap-1.5">
            <Icon name="search" class="h-3.5 w-3.5 shrink-0 text-ink-500" />
            <input bind:this={searchEl} bind:value={query} type="search" role="combobox" aria-expanded="true" aria-controls="model-list" aria-activedescendant={rows[cursor] ? `model-opt-${cursor}` : undefined} aria-label="Search models" placeholder="Search models…" class="field-bare min-w-0 flex-1 bg-transparent text-sm text-ink-100 placeholder:text-ink-500" />
          </span>
          {#if provider?.providerId}
            <button type="button" onclick={() => provider?.providerId && onRefresh(provider.providerId)} disabled={refreshing === provider.providerId} class="refresh" title="Ask the provider for its models again"><Icon name="refresh" class={`h-3 w-3 ${refreshing === provider.providerId ? "animate-spin" : ""}`} />{provider.needsRefresh ? "Load" : ""}</button>
          {/if}
        </div>

        <div class="flex items-center gap-1.5 px-3 pb-1" role="group" aria-label="Filter models">
          <button type="button" aria-pressed={filters.reasoning} onclick={() => toggleFilter("reasoning")} class={`fchip ${filters.reasoning ? "fchip-on" : ""}`}>Thinks</button>
          <button type="button" aria-pressed={filters.vision} onclick={() => toggleFilter("vision")} class={`fchip ${filters.vision ? "fchip-on" : ""}`}>Vision</button>
          <button type="button" aria-pressed={filters.tools} onclick={() => toggleFilter("tools")} class={`fchip ${filters.tools ? "fchip-on" : ""}`}>Tools</button>
          <button type="button" aria-pressed={filters.free} onclick={() => toggleFilter("free")} class={`fchip ${filters.free ? "fchip-on" : ""}`}>Free</button>
          {#if onFanout}
            <button type="button" aria-pressed={compareOn} onclick={() => { compareOn = !compareOn; compareKeys = []; }} class={`fchip ${compareOn ? "fchip-on" : ""}`} title="Tick several models, then send one prompt to all of them">Compare</button>
          {/if}
          {#if anyFilter}
            <span class="ml-auto flex items-center gap-1.5">
              <span class="text-xs tabular-nums text-ink-500">{visibleList.length} {visibleList.length === 1 ? "match" : "matches"}</span>
              <button type="button" class="fchip" onclick={() => { filters = { ...NO_FILTERS }; }}>Clear</button>
            </span>
          {/if}
        </div>

        <div id="model-list" role="listbox" aria-label="Models" class="max-h-[min(20rem,45vh)] overflow-y-auto px-1.5 pb-1.5" bind:this={listEl}>
          {#if noModels}
            <p class="px-3 py-5 text-center text-sm text-ink-400">No models yet. Download one to run on this computer, or add an online provider.</p>
          {:else if entries.length === 0}
            <p class="px-3 py-5 text-center text-sm text-ink-400">{query.trim() ? `No model matches “${query.trim()}”.` : provider?.needsRefresh ? "Press Load to see this provider's models." : "No models here yet."}</p>
          {/if}
          {#each entries as { m, header }, index (m.key)}
            {#if header}<div class="px-2.5 pb-1 pt-2 text-xs font-semibold text-ink-500">{header}</div>{/if}
            <div id={`model-opt-${index}`} data-index={index} role="option" aria-selected={isChatActive(m)} aria-disabled={lockedOut(m)} tabindex="-1" onclick={() => pick(m)} onkeydown={(e) => { if (e.key === " ") { e.preventDefault(); pick(m); } }} onmousemove={() => (cursor = index)} class={`row ${index === cursor ? "row-cursor" : ""} ${isChatActive(m) ? "row-active" : ""} ${lockedOut(m) ? "row-locked" : ""}`} title={lockedOut(m) ? "This chat continues on another provider" : undefined}>
              {#if compareOn}<span class={`compare-box ${compareKeys.includes(m.key) ? "compare-box-on" : ""}`} aria-hidden="true">{#if compareKeys.includes(m.key)}<Icon name="check" class="h-3 w-3" />{/if}</span>{/if}
              <span class="min-w-0 flex-1">
                <span class={`block truncate text-sm ${isChatActive(m) ? "font-semibold text-ink-50" : "text-ink-100"}`} title={m.name}>{shortName(m)}</span>
                {#if providerKey(m) !== shown || m.size_bytes || m.context}
                  <span class="block truncate text-xs text-ink-500">{providerKey(m) !== shown ? `${m.provider_label} · ` : ""}{m.size_bytes ? formatGb(m.size_bytes) : ""}{m.size_bytes && m.context ? " · " : ""}{m.context ? `${contextLabel(m.context)} context` : ""}</span>
                {/if}
              </span>
              <span class="flex shrink-0 items-center gap-1">
                {#if m.is_new}<span class="badge badge-new">New</span>{/if}
                {#if m.unavailable}<span class="badge badge-unavail">Unavailable</span>{/if}
                {#if m.vision}<span class="badge">Vision</span>{/if}
                {#if m.reasoning}<span class="badge">Thinks</span>{/if}
                {#if m.free && !m.local}<span class="badge badge-free">Free</span>{/if}
                <button type="button" onclick={(e) => { e.stopPropagation(); onToggleFavorite(m.key); }} aria-pressed={m.favorite} aria-label={m.favorite ? `Unstar ${m.name}` : `Star ${m.name}`} class={`star ${m.favorite ? "star-on" : ""}`}><Icon name={m.favorite ? "star-filled" : "star"} class="h-3.5 w-3.5" /></button>
                <span class="grid w-4 place-items-center">{#if isChatActive(m)}<Icon name="check" class="h-4 w-4 text-ink-100" />{/if}</span>
              </span>
            </div>
          {/each}
          {#if split.legacy.length > 0 && !legacyOpen}
            <button type="button" class="legacy-toggle" onclick={() => (legacyOpen = true)}>Older models ({split.legacy.length})<Icon name="chevron-right" class="h-3.5 w-3.5" /></button>
          {/if}
        </div>

        {#if compareOn && onFanout}
          <div class="flex items-center gap-2 border-t border-ink-800 px-3 py-2.5">
            <span class="text-xs text-ink-400">{compareKeys.length} selected</span>
            <button type="button" class="fanout-btn" disabled={compareKeys.length === 0} onclick={() => { open = false; onFanout?.([...compareKeys]); }}>Fan out to {compareKeys.length === 1 ? "1 model" : `${compareKeys.length} models`}</button>
            <button type="button" class="fchip ml-auto" onclick={() => { compareOn = false; compareKeys = []; }}>Done</button>
          </div>
        {/if}

        {#if levels.length > 1 && onEffort}
          <div class="border-t border-ink-800 px-3 pb-3 pt-2.5">
            <div class="flex items-center gap-2 text-sm">
              <span class="text-ink-400">Effort</span>
              <span class="font-semibold text-ink-50">{effortLabel(levels[level])}</span>
              <kbd class="ml-auto rounded bg-ink-800 px-1.5 py-0.5 text-xs text-ink-400">Ctrl+T</kbd>
            </div>
            <!-- The whole capsule takes the pointer: press anywhere to jump to
                 the nearest rung, drag to slide. The range input stays for
                 the keyboard and screen readers. -->
            <div
              class="effort mt-2"
              class:effort-dragging={dragging}
              style={`--f:${fill / 100}`}
              role="presentation"
              onpointerdown={effortDown}
              onpointermove={effortMove}
              onpointerup={effortUp}
              onpointercancel={effortUp}
            >
              <input bind:this={effortInput} type="range" min="0" max={levels.length - 1} step="1" value={level} aria-label="Thinking effort" aria-valuetext={effortLabel(levels[level])} oninput={(e) => setRung(Number((e.currentTarget as HTMLInputElement).value))} />
              <span class="effort-track" bind:this={effortTrack} aria-hidden="true"><span class="effort-fill"></span>{#each levels.slice(1, -1) as _, j (j)}<span class="effort-dot" style={`--at:${(j + 1) / (levels.length - 1)}`}></span>{/each}</span>
            </div>
          </div>
        {/if}

        {#if onTraits && active}
          {@const t = traits ?? NO_TRAITS}
          <div class="border-t border-ink-800 px-3 pb-3 pt-2.5">
            <div class="flex items-center gap-2 text-sm">
              <span class="text-ink-400">Traits</span>
              <span class="font-semibold text-ink-50">{shortName(active)}</span>
              {#if anyTraitSet(t)}<span class="badge">Set</span>{/if}
            </div>
            <div class="mt-2 space-y-2">
              <div class="trait-row">
                <span class="trait-label">Temperature</span>
                <span class="trait-btns" role="group" aria-label="Temperature">
                  {#each TEMPERATURE_OPTIONS as o (o.id)}
                    <button type="button" aria-pressed={temperatureOptionId(t.temperature) === o.id} onclick={() => onTraits?.({ temperature: o.value })} class={`fchip ${temperatureOptionId(t.temperature) === o.id ? "fchip-on" : ""}`}>{o.label}</button>
                  {/each}
                </span>
              </div>
              <div class="trait-row">
                <span class="trait-label">Max tokens</span>
                <span class="trait-btns" role="group" aria-label="Max tokens">
                  {#each MAX_TOKENS_OPTIONS as o (o.id)}
                    <button type="button" aria-pressed={maxTokensOptionId(t.max_tokens) === o.id} onclick={() => onTraits?.({ max_tokens: o.value })} class={`fchip ${maxTokensOptionId(t.max_tokens) === o.id ? "fchip-on" : ""}`}>{o.label}</button>
                  {/each}
                </span>
              </div>
              {#if !active.local}
                <div class="trait-row">
                  <span class="trait-label">Service tier</span>
                  <span class="trait-btns" role="group" aria-label="Service tier">
                    {#each SERVICE_TIER_OPTIONS as o (o.id)}
                      <button type="button" aria-pressed={serviceTierOptionId(t.service_tier) === o.id} onclick={() => onTraits?.({ service_tier: o.value })} class={`fchip ${serviceTierOptionId(t.service_tier) === o.id ? "fchip-on" : ""}`}>{o.label}</button>
                    {/each}
                  </span>
                </div>
              {/if}
            </div>
          </div>
        {/if}

        {#if folderName && active}
          <div class="border-t border-ink-800 px-3 py-2.5">
            {#if projectDefaultKey === active.key}
              <div class="flex items-center gap-2 text-xs text-ink-400">
                <Icon name="check" class="h-3.5 w-3.5 text-ink-200" />
                <span class="flex-1">Default for {folderName}</span>
                <button type="button" class="fchip" onclick={() => onClearProjectDefault?.()}>Clear</button>
              </div>
            {:else if onSetProjectDefault}
              <button type="button" class="prov-row" onclick={() => onSetProjectDefault?.()}>
                <span class="prov-icon"><Icon name="folder" class="h-3.5 w-3.5" /></span>
                <span class="flex-1 text-sm text-ink-100">Set as default for {folderName}</span>
              </button>
            {/if}
          </div>
        {/if}
      {/if}
    </div>
  {/if}
</div>

<style>
  .model-chip {
    display: inline-flex;
    height: 2rem;
    align-items: center;
    gap: 0.4rem;
    border-radius: 0.6rem;
    padding: 0 0.55rem;
    font-size: 0.8125rem;
    color: var(--color-ink-300);
    transition: background-color 150ms ease-out;
  }
  .model-chip:hover:not(:disabled),
  .model-chip[aria-expanded="true"] {
    background: color-mix(in oklab, var(--color-veil) 6%, transparent);
  }
  .model-chip:disabled {
    opacity: 0.5;
  }
  .picker {
    position: absolute;
    right: 0;
    bottom: calc(100% + 0.5rem);
    z-index: 40;
    width: min(24rem, calc(100vw - 2rem));
    overflow: hidden;
    border-radius: 0.75rem;
    border: 1px solid var(--color-ink-700);
    box-shadow: var(--shadow-elev);
    transform-origin: bottom right;
  }
  .fchip {
    border-radius: 9999px;
    border: 1px solid var(--color-ink-700);
    padding: 0.1rem 0.55rem;
    font-size: 0.75rem;
    color: var(--color-ink-400);
    transition: color 120ms ease-out, background-color 120ms ease-out, border-color 120ms ease-out;
  }
  .fchip:hover {
    color: var(--color-ink-100);
  }
  .fchip-on {
    border-color: var(--color-ink-600);
    background: var(--color-ink-700);
    color: var(--color-ink-50);
  }
  .prov-head {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 0.6rem;
    border-bottom: 1px solid var(--color-ink-800);
    padding: 0.6rem 0.75rem;
    transition: background-color 120ms ease-out;
  }
  .prov-head:hover {
    background: color-mix(in oklab, var(--color-veil) 5%, transparent);
  }
  .prov-row {
    display: flex;
    width: 100%;
    align-items: center;
    gap: 0.6rem;
    border-radius: 0.5rem;
    padding: 0.45rem 0.55rem;
    text-align: left;
    transition: background-color 120ms ease-out;
  }
  .prov-row:hover,
  .prov-row:focus-visible {
    background: color-mix(in oklab, var(--color-veil) 6%, transparent);
  }
  .prov-icon {
    display: grid;
    height: 1.5rem;
    width: 1.5rem;
    flex-shrink: 0;
    place-items: center;
    border-radius: 0.4rem;
    background: var(--color-ink-800);
    color: var(--color-ink-300);
  }
  .badge {
    border-radius: 0.3rem;
    background: var(--color-ink-800);
    padding: 0.05rem 0.35rem;
    font-size: 0.75rem;
    font-weight: 500;
    color: var(--color-ink-300);
  }
  .badge-free {
    background: color-mix(in oklab, #10b981 16%, transparent);
    /* The emerald token flips to #047857 in the light theme; a fixed mint
       was ~1.5:1 on the light page. */
    color: var(--color-emerald-300, #6ee7b7);
  }
  .badge-new {
    background: color-mix(in oklab, var(--color-ember-500) 20%, transparent);
    color: var(--color-ember-300);
  }
  .badge-unavail {
    background: color-mix(in oklab, #f59e0b 18%, transparent);
    color: #fbbf24;
  }
  .row-locked {
    cursor: not-allowed;
    opacity: 0.45;
  }
  .compare-box {
    display: grid;
    height: 1.1rem;
    width: 1.1rem;
    flex-shrink: 0;
    place-items: center;
    border-radius: 0.25rem;
    border: 1px solid var(--color-ink-600);
    color: var(--color-ink-50);
  }
  .compare-box-on {
    border-color: var(--color-ember-500);
    background: var(--color-ember-500);
  }
  .legacy-toggle {
    display: flex;
    width: 100%;
    align-items: center;
    justify-content: space-between;
    border-radius: 0.5rem;
    padding: 0.45rem 0.55rem;
    font-size: 0.8125rem;
    color: var(--color-ink-400);
  }
  .legacy-toggle:hover {
    background: color-mix(in oklab, var(--color-veil) 6%, transparent);
    color: var(--color-ink-100);
  }
  .fanout-btn {
    border-radius: 0.5rem;
    background: var(--color-ember-500);
    padding: 0.35rem 0.75rem;
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--color-ink-50);
  }
  .fanout-btn:disabled {
    opacity: 0.5;
  }
  .trait-row {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }
  .trait-label {
    width: 6.5rem;
    flex-shrink: 0;
    font-size: 0.8125rem;
    color: var(--color-ink-400);
  }
  .trait-btns {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
  }
  .prov-row:disabled,
  .prov-head:disabled {
    cursor: not-allowed;
    opacity: 0.45;
  }
  .refresh {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    border-radius: 0.35rem;
    padding: 0.15rem 0.35rem;
    font-size: 0.75rem;
    color: var(--color-ink-500);
  }
  .refresh:hover {
    color: var(--color-ink-100);
  }
  .row {
    display: flex;
    cursor: pointer;
    align-items: center;
    gap: 0.6rem;
    border-radius: 0.5rem;
    padding: 0.45rem 0.55rem;
  }
  .row-cursor {
    background: color-mix(in oklab, var(--color-veil) 6%, transparent);
  }
  .row-active {
    background: color-mix(in oklab, var(--color-veil) 8%, transparent);
  }
  .row-active.row-cursor {
    background: color-mix(in oklab, var(--color-veil) 12%, transparent);
  }
  .star {
    display: grid;
    height: 1.4rem;
    width: 1.4rem;
    place-items: center;
    border-radius: 0.35rem;
    color: var(--color-ink-500);
    opacity: 0;
    transition: opacity 120ms ease-out, color 120ms ease-out;
  }
  .row:hover .star,
  .row-cursor .star,
  .star:focus-visible,
  .star-on {
    opacity: 1;
  }
  .star:hover,
  .star-on {
    color: var(--color-ember-300);
  }
  /* The effort bar: a thick rounded capsule whose fill springs between
     rungs, with the knob riding just inside the cap. At the top rung it
     breathes and shines — you can feel the power. */
  .effort {
    position: relative;
    height: 2.9rem;
    cursor: pointer;
    touch-action: none;
    user-select: none;
  }
  /* Kept for the keyboard and screen readers; the capsule itself takes the
     pointer (see effortDown), so the input never steals a press. */
  .effort input {
    position: absolute;
    inset: 0;
    z-index: 2;
    width: 100%;
    height: 100%;
    margin: 0;
    opacity: 0;
    pointer-events: none;
  }
  .effort-track {
    position: absolute;
    left: 0.6rem;
    right: 0.6rem;
    top: 50%;
    height: 2.3rem;
    transform: translateY(-50%);
    border-radius: 9999px;
    background: var(--color-ink-800);
    box-shadow: inset 0 1px 2px rgb(0 0 0 / 0.35);
  }
  .effort-fill {
    position: absolute;
    inset: 0 auto 0 0;
    /* One cap wide at the lowest rung, the whole capsule at the top; the
       knob's centre sits exactly on the rung (and on its dot). */
    width: calc(2.3rem + var(--f) * (100% - 2.3rem));
    overflow: hidden;
    border-radius: 9999px;
    background: var(--color-ember-500);
    transition: width 180ms ease-out;
  }
  .effort-fill::after {
    content: "";
    position: absolute;
    right: 0.275rem;
    top: 50%;
    height: 1.75rem;
    width: 1.75rem;
    transform: translateY(-50%) scale(1);
    border-radius: 9999px;
    background: var(--color-ink-50);
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.3);
    transition: transform 150ms ease-out, box-shadow 150ms ease-out;
  }
  .effort-dragging .effort-fill {
    transition-duration: 120ms;
  }
  .effort-dot {
    position: absolute;
    left: calc(1.15rem + var(--at) * (100% - 2.3rem));
    top: 50%;
    height: 0.3rem;
    width: 0.3rem;
    transform: translate(-50%, -50%);
    border-radius: 9999px;
    background: rgb(255 243 224 / 0.7);
    box-shadow: 0 0 3px rgb(0 0 0 / 0.35);
    pointer-events: none;
  }
  .effort input:focus-visible ~ .effort-track {
    outline: 2px solid var(--color-ink-50);
    outline-offset: 3px;
  }
  @media (prefers-reduced-motion: reduce) {
    .effort-fill,
    .effort-fill::after {
      transition: none;
    }
  }
</style>
