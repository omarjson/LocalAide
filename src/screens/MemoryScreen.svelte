<script lang="ts">
  import { onMount } from "svelte";
  import { fade, slide } from "svelte/transition";
  import Button from "../components/Button.svelte";
  import ConfirmDialog from "../components/ConfirmDialog.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import ErrorBanner from "../components/ErrorBanner.svelte";
  import Icon from "../components/Icon.svelte";
  import PageHeader from "../components/PageHeader.svelte";
  import Switch from "../components/Switch.svelte";
  import TextField from "../components/TextField.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { showToast } from "../lib/toast.svelte";
  import { formatBytes } from "../lib/format";
  import { openChat } from "../lib/chats.svelte";
  import { screenRequest } from "../lib/nav.svelte";
  import type { HubNode, MemoryImportProfile, MemoryNote, MemoryRevert, MemorySettings, NoteAttachment } from "../lib/api/bindings";

  type NoteView = {
    id?: string;
    path: string;
    title: string;
    tags: string[];
    updated: string;
    preview: string;
    size: number;
    modified: number;
    pinned: boolean;
  };

  type SuggestionView = {
    file: string;
    title: string;
    content: string;
  };

  let notes = $state<NoteView[]>([]);
  let query = $state("");
  let selectedTag = $state<string>("All");
  let loading = $state(true);
  let showNew = $state(false);
  let newTitle = $state("");
  let newContent = $state("");
  let newTags = $state("");
  let searching = $state(false);
  let selectedNote = $state<NoteView | null>(null);
  let selectedContent = $state("");
  let selectedTagsEdit = $state("");
  let viewing = $state(false);
  let editing = $state(false);
  let errorMsg = $state<string | null>(null);
  let pendingDeletePath = $state<string | null>(null);
  let showForgetAllConfirm = $state(false);
  let notesDirty = $state(false);
  let suggestions = $state<SuggestionView[]>([]);
  let exporting = $state(false);

  // Slice 6: memory settings, import, sync, note work, attachments.
  let memSettings = $state<MemorySettings | null>(null);
  let importProfiles = $state<MemoryImportProfile[]>([]);
  let importBusy = $state(false);
  let importMsg = $state<string | null>(null);
  let hubNodes = $state<HubNode[]>([]);
  let syncBusy = $state<string | null>(null);
  let syncMsg = $state<string | null>(null);
  let reverts = $state<MemoryRevert[]>([]);
  let noteStatus = $state<string | null>(null);
  let linkedThreads = $state<string[]>([]);
  let attachments = $state<NoteAttachment[]>([]);
  let conflict = $state<{ theirs: string; theirsModified: number } | null>(null);
  let summarizing = $state(false);

  const fmtDate = (mod?: number) => {
    if (!mod) return "—";
    const date = new Date(mod * 1000);
    const diff = (Date.now() - date.getTime()) / 86400000;
    if (diff < 1) return "Today";
    if (diff < 2) return "Yesterday";
    return date.toLocaleDateString();
  };

  const load = async () => {
    loading = true;
    errorMsg = null;
    try {
      const raw = await api.listMemories();
      notes = raw.map((note: MemoryNote): NoteView => {
        const title = note.title || (note.path.split(/[\\/]/).pop()?.replace(/\.md$/, "") ?? "Untitled");
        const content = note.content || "";
        return {
          id: note.id,
          path: note.path,
          title,
          tags: note.tags || [],
          updated: fmtDate(note.modified),
          preview: content.slice(0, 160) || "A saved note.",
          size: note.size,
          modified: note.modified,
          pinned: note.pinned === true,
        };
      });
      const waiting = await api.pendingSuggestions().catch(() => []);
      suggestions = waiting.map((suggestion) => ({
        file: suggestion.file,
        title: suggestion.title,
        content: suggestion.content,
      }));
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
      notes = [];
    } finally {
      loading = false;
    }
  };

  const createNote = async () => {
    if (!newTitle.trim()) return;
    const tagList = newTags.split(",").map((tag) => tag.trim()).filter(Boolean);
    try {
      await api.createMemory({ title: newTitle.trim(), content: newContent.trim(), tags: tagList });
      showNew = false;
      newTitle = "";
      newContent = "";
      newTags = "";
      await load();
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const openNote = async (note: NoteView) => {
    selectedNote = note;
    selectedTagsEdit = note.tags.join(", ");
    errorMsg = null;
    conflict = null;
    noteStatus = note.tags.find((t) => ["idea", "doing", "done"].includes(t)) ?? null;
    try {
      selectedContent = await api.readMemory(note.path);
      linkedThreads = await api.noteLinks(note.path);
      attachments = await api.noteAttachmentsList(note.path);
      viewing = true;
      editing = false;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
      viewing = false;
    }
  };

  const saveNote = async () => {
    if (!selectedNote) return;
    const tagList = selectedTagsEdit.split(",").map((tag) => tag.trim()).filter(Boolean);
    try {
      const updated = await api.memoryUpdateChecked(selectedNote.path, selectedContent, tagList, selectedNote.modified);
      selectedNote.tags = tagList;
      selectedNote.modified = updated.modified;
      editing = false;
      await load();
    } catch (e: unknown) {
      if ((e as { code?: string })?.code === "NOTE_CONFLICT") {
        // The note changed since it was opened: show both versions.
        const theirs = await api.readMemory(selectedNote.path).catch(() => "");
        conflict = { theirs, theirsModified: selectedNote.modified };
      } else {
        errorMsg = errorMessage(e);
      }
    }
  };

  const keepMine = async () => {
    if (!selectedNote || !conflict) return;
    const tagList = selectedTagsEdit.split(",").map((tag) => tag.trim()).filter(Boolean);
    try {
      await api.updateMemory({ path: selectedNote.path, content: selectedContent, tags: tagList });
      conflict = null;
      editing = false;
      await load();
      showToast("Kept your version.");
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const useTheirs = async () => {
    if (!selectedNote || !conflict) return;
    selectedContent = conflict.theirs;
    conflict = null;
    await load();
    showToast("Loaded the newer version.");
  };

  // Slice 6 helpers: settings, import, sync, note work.
  const loadSlice6 = async () => {
    try {
      memSettings = await api.memorySettingsGet();
      importProfiles = await api.memoryImportDiscover();
      hubNodes = (await api.fleetGet()).nodes;
      reverts = await api.memoryRevertsList();
    } catch (e: unknown) {
      // Memory extras are additive; the notes list still works without them.
      errorMsg = errorMessage(e);
    }
  };

  const saveMemSettings = async () => {
    if (!memSettings) return;
    try {
      memSettings = await api.memorySettingsSet(memSettings);
      showToast("Memory settings saved.");
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const runImport = async (profile: MemoryImportProfile) => {
    importBusy = true;
    importMsg = null;
    try {
      const result = await api.memoryImportRun(profile.format, profile.root);
      importMsg = `Imported ${result.imported.length} of ${result.total} memories from ${profile.label}${result.skipped.length ? ` (${result.skipped.length} skipped: already there or unreadable)` : ""}.`;
      await load();
    } catch (e: unknown) {
      importMsg = errorMessage(e);
    } finally {
      importBusy = false;
    }
  };

  const syncPush = async (node: HubNode) => {
    syncBusy = node.id;
    syncMsg = null;
    try {
      const result = await api.memorySyncPush(node.id);
      syncMsg = `Pushed to ${result.node}: ${result.accepted.length} accepted, ${result.conflicts.length} conflicts (newer kept).`;
      reverts = await api.memoryRevertsList();
    } catch (e: unknown) {
      syncMsg = errorMessage(e);
    } finally {
      syncBusy = null;
    }
  };

  const syncPull = async (node: HubNode) => {
    syncBusy = node.id;
    syncMsg = null;
    try {
      const result = await api.memorySyncPull(node.id);
      syncMsg = `Pulled from ${result.node}: ${result.accepted.length} accepted, ${result.conflicts.length} conflicts (newer kept; losers stay restorable for 30 days).`;
      reverts = await api.memoryRevertsList();
      await load();
    } catch (e: unknown) {
      syncMsg = errorMessage(e);
    } finally {
      syncBusy = null;
    }
  };

  const restoreRevert = async (revert: MemoryRevert) => {
    try {
      await api.memoryRevertRestore(revert.id);
      reverts = await api.memoryRevertsList();
      await load();
      showToast("Restored the reverted copy as a new note.");
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const setStatus = async (status: string) => {
    if (!selectedNote) return;
    try {
      const updated = await api.noteSetStatus(selectedNote.path, status);
      noteStatus = status;
      selectedNote.tags = updated.tags ?? [];
      selectedNote.modified = updated.modified;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const startWork = async () => {
    if (!selectedNote) return;
    try {
      const { thread_id } = await api.noteStartWork(selectedNote.path);
      noteStatus = "doing";
      linkedThreads = await api.noteLinks(selectedNote.path);
      openChat({ id: thread_id, title: selectedNote.title, created_at: Date.now(), updated_at: Date.now(), message_count: 1, folder: null });
      screenRequest.screen = "chat";
      screenRequest.tick += 1;
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const summarizeThread = async (threadId: string) => {
    summarizing = true;
    try {
      const summary = await api.memorySummarizeThread(threadId);
      await api.createMemory({ title: `From chat: ${selectedNote?.title ?? threadId}`, content: summary, tags: ["from-chat"] });
      await load();
      showToast("Saved the chat summary as a memory.");
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      summarizing = false;
    }
  };

  const onAttachmentPicked = async (event: Event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file || !selectedNote) return;
    if (file.size > 50 * 1024 * 1024) {
      errorMsg = "Attachments are at most 50 MB.";
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      let binary = "";
      for (let i = 0; i < buf.length; i += 8192) binary += String.fromCharCode(...buf.subarray(i, i + 8192));
      const added = await api.noteAttachmentAdd(selectedNote.path, file.name, btoa(binary));
      attachments = [...attachments, added];
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      input.value = "";
    }
  };

  const removeAttachment = async (name: string) => {
    if (!selectedNote) return;
    try {
      attachments = await api.noteAttachmentRemove(selectedNote.path, name);
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const deleteNote = async (path: string) => {
    errorMsg = null;
    try {
      await api.deleteMemory(path);
      if (selectedNote?.path === path) {
        viewing = false;
        selectedNote = null;
      }
      notes = notes.filter((note) => note.path !== path);
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const askDelete = (path: string) => {
    pendingDeletePath = path;
  };

  const togglePin = async (note: NoteView) => {
    errorMsg = null;
    try {
      const updated = await api.setMemoryPinned(note.path, !note.pinned);
      notes = notes.map((n) => (n.path === note.path ? { ...n, pinned: updated.pinned === true } : n));
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const acceptSuggestion = async (file: string) => {
    errorMsg = null;
    try {
      await api.acceptSuggestion(file);
      suggestions = suggestions.filter((s) => s.file !== file);
      await load();
      showToast("Note saved.");
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const dismissSuggestion = async (file: string) => {
    errorMsg = null;
    try {
      await api.dismissSuggestion(file);
      suggestions = suggestions.filter((s) => s.file !== file);
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  const exportAll = async () => {
    if (notes.length === 0 || exporting) return;
    exporting = true;
    try {
      const body = notes
        .map((note) => `# ${note.title}\n\n${note.preview}${note.preview.length >= 160 ? "…" : ""}\n`)
        .join("\n---\n\n");
      const header = `# LocalAide notes\n\nExported ${new Date().toLocaleString()} · ${notes.length} notes\n\n`;
      const saved = await api.saveChatMarkdown("localaide-notes.md", header + body);
      if (saved) showToast("Notes exported.");
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    } finally {
      exporting = false;
    }
  };

  const confirmDelete = async () => {
    const path = pendingDeletePath;
    pendingDeletePath = null;
    if (path) await deleteNote(path);
  };

  const executeForgetAll = async () => {
    errorMsg = null;
    try {
      await api.forgetAllMemories();
      showForgetAllConfirm = false;
      viewing = false;
      selectedNote = null;
      notes = [];
    } catch (e: unknown) {
      errorMsg = errorMessage(e);
    }
  };

  onMount(() => {
    void load();
    void loadSlice6();
  });

  $effect(() => {
    if (!query.trim() || query.length < 3) {
      // A search cut short by editing the query must not stay "searching".
      searching = false;
      if (notesDirty) {
        notesDirty = false;
        void load();
      }
      return;
    }
    let active = true;
    searching = true;
    const timer = setTimeout(async () => {
      try {
        const found = await api.searchMemories(query);
        if (!active) return;
        notes = found.map((result) => {
          const path = result.path || "";
          const title = result.title || (path.split(/[\\/]/).pop()?.replace(/\.md$/, "") ?? "Untitled");
          return {
            path,
            title,
            tags: [],
            updated: fmtDate(result.modified || 0),
            preview: result.snippet || "",
            size: result.size,
            modified: result.modified || 0,
            pinned: false,
          };
        });
        notesDirty = true;
      } catch (e: unknown) {
        if (active) errorMsg = errorMessage(e);
      } finally {
        if (active) searching = false;
      }
    }, 150);

    return () => {
      active = false;
      clearTimeout(timer);
    };
  });

  const allTags = $derived.by<string[]>(() => {
    const tagSet = new Set<string>();
    for (const note of notes) for (const tag of note.tags) tagSet.add(tag);
    return ["All", ...Array.from(tagSet)];
  });

  // One glance: how many notes there are and how much room they take.
  const totals = $derived.by(() => {
    const count = searching ? notes.length : filteredNotes.length;
    const bytes = (searching ? notes : filteredNotes).reduce((sum, note) => sum + (note.size || 0), 0);
    return { count, bytes };
  });

  const filteredNotes = $derived.by<NoteView[]>(() => {
    let result = notes;
    if (selectedTag !== "All") result = result.filter((note) => note.tags.includes(selectedTag));
    if (query.trim().length > 0 && query.trim().length < 3) {
      result = result.filter((note) => note.title.toLowerCase().includes(query.toLowerCase()) || note.tags.some((tag) => tag.toLowerCase().includes(query.toLowerCase())));
    }
    return result;
  });

  const pinnedNotes = $derived(filteredNotes.filter((note) => note.pinned));
  const unpinnedNotes = $derived(filteredNotes.filter((note) => !note.pinned));

  // The timeline: unpinned notes grouped by month, newest first.
  const timeline = $derived.by<{ label: string; notes: NoteView[] }[]>(() => {
    const months = new Map<string, NoteView[]>();
    for (const note of unpinnedNotes) {
      const date = new Date(note.modified * 1000);
      const label = date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
      const bucket = months.get(label);
      if (bucket) bucket.push(note);
      else months.set(label, [note]);
    }
    return Array.from(months, ([label, list]) => ({ label, notes: list }));
  });
</script>

<div class="mx-auto max-w-5xl pb-10">
  <PageHeader title="Memory" description="Save notes that LocalAide can recall during future chats.">
    {#snippet actions()}
      <Button variant="secondary" disabled={notes.length === 0 || exporting} onclick={() => void exportAll()}>Export all</Button>
      <Button variant="danger" disabled={notes.length === 0} onclick={() => showForgetAllConfirm = true}>Forget all</Button>
      <Button variant="primary" onclick={() => showNew = !showNew}><Icon name="plus" class="h-[18px] w-[18px]" />New note</Button>
    {/snippet}
  </PageHeader>

  {#if errorMsg}
    <div class="mb-4"><ErrorBanner message={errorMsg} onRetry={() => void load()} onDismiss={() => errorMsg = null} /></div>
  {/if}

  {#if suggestions.length > 0}
    <div class="mb-5 rounded-lg border border-ink-700 bg-ink-800 p-4" transition:slide={{ duration: 150 }}>
      <div class="flex items-center justify-between">
        <h2 class="flex items-center gap-2 font-semibold text-ink-50">
          Review suggestions
          <span class="rounded-full border border-ink-600 bg-veil/8 px-2 py-0.5 text-sm text-ink-300">{suggestions.length}</span>
        </h2>
        <p class="text-sm text-ink-400">The model noticed these while chatting.</p>
      </div>
      <div class="mt-3 space-y-2">
        {#each suggestions as suggestion (suggestion.file)}
          <div class="rounded-md border border-ink-700 bg-ink-900 p-3">
            <div class="flex items-start justify-between gap-3">
              <div class="min-w-0">
                <p class="truncate font-medium text-ink-100">{suggestion.title}</p>
                <p class="mt-1 line-clamp-2 text-sm leading-6 text-ink-400">{suggestion.content}</p>
              </div>
              <div class="flex shrink-0 items-center gap-2">
                <Button variant="primary" onclick={() => void acceptSuggestion(suggestion.file)}>Save</Button>
                <Button variant="subtle" onclick={() => void dismissSuggestion(suggestion.file)}>Dismiss</Button>
              </div>
            </div>
          </div>
        {/each}
      </div>
    </div>
  {/if}

  {#if showNew}
    <div class="mb-5 rounded-lg border border-ink-700 bg-ink-900 p-4" transition:slide={{ duration: 150 }}>
      <div class="flex items-center justify-between">
        <h2 class="font-semibold text-ink-50">New note</h2>
        <Button variant="subtle" ariaLabel="Close new note" onclick={() => showNew = false}><Icon name="close" class="h-4 w-4" /></Button>
      </div>
      <div class="mt-4 space-y-3">
        <TextField bind:value={newTitle} label="Title" placeholder="Example: Project meeting notes" />
        <TextField bind:value={newTags} label="Tags" placeholder="Work, home, plans" />
        <label class="block text-sm text-ink-400">Note<textarea rows={6} placeholder="Write the note here…" bind:value={newContent} class="mt-1 w-full resize-y rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm leading-6 text-ink-100 outline-none placeholder:text-ink-400 focus:border-edge"></textarea></label>
        <div class="flex justify-end gap-2"><Button variant="subtle" onclick={() => showNew = false}>Cancel</Button><Button variant="primary" disabled={!newTitle.trim()} onclick={() => void createNote()}>Save note</Button></div>
      </div>
    </div>
  {/if}

  {#if viewing && selectedNote}
    <div class="mb-5 rounded-lg border border-ink-700 bg-ink-900 p-5" transition:slide={{ duration: 150 }}>
      <div class="flex flex-col gap-3 border-b border-ink-800 pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div class="min-w-0"><h2 class="font-semibold text-ink-50">{selectedNote.title}</h2><p class="truncate text-sm text-ink-400 font-mono">{selectedNote.path}</p></div>
        <div class="flex items-center gap-2">
          {#if editing}
            <Button variant="primary" onclick={() => void saveNote()}>Save changes</Button>
            <Button variant="subtle" onclick={() => editing = false}>Cancel</Button>
          {:else}
            <Button variant="secondary" onclick={() => editing = true}>Edit</Button>
            <Button variant="danger" onclick={() => askDelete(selectedNote!.path)}>Delete</Button>
            <Button variant="subtle" onclick={() => viewing = false}>Close</Button>
          {/if}
        </div>
      </div>
      {#if editing}
        <div class="mt-4 space-y-3">
          <TextField bind:value={selectedTagsEdit} label="Tags" placeholder="Work, home, plans" />
          <textarea aria-label="Memory content" rows={12} bind:value={selectedContent} class="w-full resize-y rounded-md border border-ink-700 bg-ink-950 px-3 py-2 text-sm leading-6 text-ink-100 outline-none focus:border-edge"></textarea>
        </div>
      {:else}
        {#if selectedNote.tags.length > 0}<div class="mt-4 flex flex-wrap gap-2">{#each selectedNote.tags as tag}<span class="rounded-full border border-ink-700 bg-ink-800 px-2.5 py-1 text-sm text-ink-300">#{tag}</span>{/each}</div>{/if}
        <div class="mt-4 max-h-96 overflow-y-auto rounded-md border border-ink-700 bg-ink-950 p-4"><pre class="whitespace-pre-wrap text-sm leading-6 text-ink-200">{selectedContent}</pre></div>
      {/if}
      <!-- Slice 6: work status, start work, linked threads, attachments. -->
      <div class="mt-4 flex flex-wrap items-center gap-2 border-t border-ink-800 pt-3">
        <span class="text-sm text-ink-400">Status:</span>
        {#each ["idea", "doing", "done"] as s (s)}
          <button type="button" onclick={() => void setStatus(s)} class={`rounded-full px-3 py-1 text-sm ${noteStatus === s ? "bg-ink-100 font-semibold text-on-ember" : "border border-ink-700 bg-ink-900 text-ink-400 hover:text-ink-50"}`}>{s}</button>
        {/each}
        <Button variant="primary" onclick={() => void startWork()}>Start work from this note</Button>
      </div>
      {#if linkedThreads.length > 0}
        <div class="mt-3 space-y-1">
          <p class="text-sm text-ink-400">Linked threads:</p>
          {#each linkedThreads as tid (tid)}
            <div class="flex items-center gap-2 text-sm">
              <span class="font-mono text-xs text-ink-300">{tid}</span>
              <Button onclick={() => { openChat({ id: tid, title: selectedNote!.title, created_at: Date.now(), updated_at: Date.now(), message_count: 0, folder: null }); screenRequest.screen = "chat"; screenRequest.tick += 1; }}>Open</Button>
              <Button disabled={summarizing} onclick={() => void summarizeThread(tid)}>{summarizing ? "Summarizing…" : "Remember this chat"}</Button>
              <Button onclick={async () => { linkedThreads = await api.noteUnlink(selectedNote!.path, tid); }}>Unlink</Button>
            </div>
          {/each}
        </div>
      {/if}
      <div class="mt-3">
        <p class="text-sm text-ink-400">Attachments (paste or drop a file, at most 50 MB each):</p>
        <input type="file" aria-label="Attach a file" class="mt-1 text-sm text-ink-300" onchange={(e) => void onAttachmentPicked(e)} />
        {#if attachments.length > 0}
          <ul class="mt-2 space-y-1">
            {#each attachments as att (att.path)}
              <li class="flex items-center gap-2 text-sm text-ink-200">
                <span class="truncate">{att.name}</span>
                <span class="text-xs text-ink-500">{formatBytes(att.size)}</span>
                <Button onclick={() => void removeAttachment(att.name)}>Remove</Button>
              </li>
            {/each}
          </ul>
        {/if}
      </div>
      {#if conflict}
        <div class="mt-4 rounded-lg border border-amber-500/50 bg-amber-500/10 p-3" role="alert">
          <p class="text-sm font-semibold text-amber-200">This note changed since you opened it.</p>
          <p class="mt-1 text-sm text-ink-300">The newer version starts: “{conflict.theirs.slice(0, 160)}…”</p>
          <div class="mt-2 flex gap-2">
            <Button variant="primary" onclick={() => void useTheirs()}>Use theirs</Button>
            <Button onclick={() => void keepMine()}>Keep mine</Button>
          </div>
        </div>
      {/if}
    </div>
  {/if}

  <!-- Slice 6: memory settings, import, sync. -->
  {#if memSettings}
    <section class="mb-5 rounded-lg border border-ink-700 bg-ink-900 p-4" aria-label="Memory settings">
      <h2 class="font-semibold text-ink-50">Memory settings</h2>
      <div class="mt-3 space-y-3">
        <div class="flex items-center justify-between gap-3">
          <span class="text-sm text-ink-300">Use LocalAide memory <span class="text-ink-500">(off stops the agent seeing any memory)</span></span>
          <Switch checked={memSettings.enabled} onchange={(v) => { memSettings = { ...memSettings!, enabled: v }; void saveMemSettings(); }} label="Use memory" />
        </div>
        <div class="flex items-center justify-between gap-3">
          <span class="text-sm text-ink-300">Remember conversations <span class="text-ink-500">(the agent may save notes from chats)</span></span>
          <Switch checked={memSettings.remember_conversations} onchange={(v) => { memSettings = { ...memSettings!, remember_conversations: v }; void saveMemSettings(); }} label="Remember conversations" />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-sm text-ink-300">Memory model <span class="text-ink-500">(empty = the chat model; used to summarize a chat into a memory)</span></span>
          <input aria-label="Memory model" class="min-w-0 flex-1 rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100" placeholder="e.g. gpt-5-mini" bind:value={memSettings.model} onchange={() => void saveMemSettings()} />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-sm text-ink-300">What the agent may do with memory:</span>
          {#each [["none", "None"], ["read", "Read"], ["read_write", "Read + write"]] as [value, label] (value)}
            <button type="button" onclick={() => { memSettings = { ...memSettings!, agent_access: value as "none" | "read" | "read_write" }; void saveMemSettings(); }} class={`rounded-full px-3 py-1 text-sm ${memSettings.agent_access === value ? "bg-ink-100 font-semibold text-on-ember" : "border border-ink-700 bg-ink-950 text-ink-400 hover:text-ink-50"}`}>{label}</button>
          {/each}
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <span class="text-sm text-ink-300">Memories per turn (the inspector in chat shows which ones were used):</span>
          <input aria-label="Memories per turn" type="number" min="0" max="20" class="w-20 rounded-lg border border-ink-700 bg-ink-950 px-3 py-2 text-sm text-ink-100" bind:value={memSettings.per_turn_limit} onchange={() => void saveMemSettings()} />
        </div>
      </div>
    </section>
  {/if}

  <section class="mb-5 rounded-lg border border-ink-700 bg-ink-900 p-4" aria-label="Import memories">
    <h2 class="font-semibold text-ink-50">Import memories</h2>
    <p class="mt-1 text-sm text-ink-400">Memories found on this device from Codex, Claude, OMO and Aside. Import copies up to 32 per batch; notes you already have are skipped.</p>
    {#if importMsg}<p class="mt-2 text-sm text-ink-200">{importMsg}</p>{/if}
    {#if importProfiles.length === 0}
      <p class="mt-2 text-sm text-ink-500">No Codex, Claude, OMO or Aside memories found on this device.</p>
    {:else}
      <ul class="mt-3 space-y-2">
        {#each importProfiles as profile (profile.format + profile.root)}
          <li class="flex flex-wrap items-center gap-2 rounded-lg border border-ink-800 p-3">
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium text-ink-100">{profile.label} — {profile.count} notes</span>
              <span class="block truncate text-xs text-ink-500">{profile.preview.map((p) => p.title).join(" · ")}</span>
            </span>
            <Button variant="primary" disabled={importBusy} onclick={() => void runImport(profile)}>{importBusy ? "Importing…" : "Import (up to 32)"}</Button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <section class="mb-5 rounded-lg border border-ink-700 bg-ink-900 p-4" aria-label="Memory sync">
    <h2 class="font-semibold text-ink-50">Memory sync across devices</h2>
    <p class="mt-1 text-sm text-ink-400">Sync notes with a hub node (Fleet → Hub nodes). Newer wins; the losing copy is kept for 30 days below and can be restored. A node answers while its share session is up — re-enroll it with its fresh link after a restart.</p>
    {#if syncMsg}<p class="mt-2 text-sm text-ink-200">{syncMsg}</p>{/if}
    {#if hubNodes.length === 0}
      <p class="mt-2 text-sm text-ink-500">No hub nodes enrolled yet. Enroll one on the Fleet screen.</p>
    {:else}
      <ul class="mt-3 space-y-2">
        {#each hubNodes as node (node.id)}
          <li class="flex flex-wrap items-center gap-2 rounded-lg border border-ink-800 p-3">
            <span class="min-w-0 flex-1">
              <span class="block text-sm font-medium text-ink-100">{node.label}</span>
              <span class="block truncate font-mono text-xs text-ink-500">{node.base_url}</span>
            </span>
            <Button disabled={syncBusy === node.id} onclick={() => void syncPush(node)}>{syncBusy === node.id ? "Syncing…" : "Push"}</Button>
            <Button variant="primary" disabled={syncBusy === node.id} onclick={() => void syncPull(node)}>{syncBusy === node.id ? "Syncing…" : "Pull"}</Button>
          </li>
        {/each}
      </ul>
    {/if}
    {#if reverts.length > 0}
      <h3 class="mt-4 text-sm font-semibold text-ink-100">Reverted copies (30 days)</h3>
      <ul class="mt-2 space-y-1">
        {#each reverts as revert (revert.id)}
          <li class="flex items-center gap-2 text-sm text-ink-300">
            <span class="truncate">{revert.title}</span>
            <span class="text-xs text-ink-500">{new Date(revert.at * 1000).toLocaleDateString()}</span>
            <Button onclick={() => void restoreRevert(revert)}>Restore</Button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>

  <div class="mb-5 space-y-3">
    <TextField bind:value={query} type="search" icon="search" ariaLabel="Search notes" placeholder="Search notes" />
    {#if !loading && notes.length > 0}
      <div class="flex flex-wrap items-center gap-2">
        <span class="rounded-full border border-ink-700 bg-ink-900 px-2.5 py-1 text-sm text-ink-300">{totals.count} {totals.count === 1 ? "note" : "notes"}</span>
        {#if totals.bytes > 0}
          <span class="rounded-full border border-ink-700 bg-ink-900 px-2.5 py-1 text-sm text-ink-300">{formatBytes(totals.bytes)}</span>
        {/if}
        {#if searching}
          <span class="rounded-full border border-ink-600 bg-veil/8 px-2.5 py-1 text-sm text-ember-200" role="status">Searching…</span>
        {/if}
      </div>
    {/if}
    {#if query}<Button variant="subtle" onclick={() => { query = ""; void load(); }}>Clear search</Button>{/if}
    {#if allTags.length > 1}
      <div class="flex flex-wrap items-center gap-2">{#each allTags as tag}<button type="button" onclick={() => selectedTag = tag} class={`rounded-full px-3 py-1 text-sm transition-colors ${selectedTag === tag ? "bg-ink-100 font-semibold text-on-ember" : "border border-ink-700 bg-ink-900 text-ink-400 hover:text-ink-50"}`}>{tag === "All" ? "All notes" : `#${tag}`}</button>{/each}</div>
    {/if}
  </div>

  {#if loading}
    <div class="rounded-lg border border-ink-700 bg-ink-900 px-4 py-12 text-center text-sm text-ink-400">Loading notes…</div>
  {:else if searching}
    <div class="rounded-lg border border-ink-700 bg-ink-900 px-4 py-12 text-center text-sm text-ink-400">Searching notes…</div>
  {:else if filteredNotes.length === 0}
    <EmptyState icon="memory" title={query.trim() ? "No notes match" : "No notes yet"} description={query.trim() ? "Try different words, or clear the search." : "Create a note and LocalAide can recall it in future chats."}>
      {#snippet action()}<Button variant="primary" onclick={() => showNew = true}>New note</Button>{/snippet}
    </EmptyState>
  {:else}
    <div class="space-y-3">
      {#if pinnedNotes.length > 0}
        <div class="rounded-lg border border-ink-700 bg-ink-800 p-4">
          <h2 class="flex items-center gap-2 text-sm font-semibold text-ink-100"><Icon name="pin" class="h-4 w-4" />Pinned — always in context while Recall is on</h2>
          <div class="mt-3 space-y-3">
            {#each pinnedNotes as note (note.path)}
              {#snippet pinnedRow()}
                <div class="flex items-start justify-between gap-4 rounded-md border border-ink-700 bg-ink-900 p-3">
                  <div class="min-w-0 flex-1 space-y-1.5">
                    <div class="flex flex-wrap items-center gap-2"><button type="button" onclick={() => void openNote(note)} class="truncate text-left font-semibold text-ink-50 hover:text-ember-300">{note.title}</button><span class="text-sm text-ink-400">{note.updated}</span></div>
                    <p class="line-clamp-2 text-sm leading-6 text-ink-400">{note.preview}</p>
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    <Button variant="subtle" class="h-8 w-8 px-0" ariaLabel={`Unpin ${note.title}`} onclick={() => void togglePin(note)}><Icon name="pin" class="h-4 w-4 text-ink-400" /></Button>
                    <Button variant="danger" class="h-8 w-8 px-0" ariaLabel={`Delete ${note.title}`} onclick={() => askDelete(note.path)}><Icon name="trash" class="h-4 w-4" /></Button>
                  </div>
                </div>
              {/snippet}
              {@render pinnedRow()}
            {/each}
          </div>
        </div>
      {/if}
      {#if pinnedNotes.length > 0 && unpinnedNotes.length > 0}
        <p class="px-1 pt-2 text-sm font-medium text-ink-500">All notes</p>
      {/if}
      {#each timeline as month (month.label)}
        <div class="pt-1">
          <p class="px-1 pb-2 text-sm font-medium text-ink-500">{month.label}</p>
          <div class="space-y-3 border-l border-ink-800 pl-4">
            {#each month.notes as note (note.path)}
              <div class="relative flex items-start justify-between gap-4 rounded-lg border border-ink-700 bg-ink-900 p-4 transition-colors hover:bg-veil/5">
                <span class="absolute -left-[21px] top-6 h-2 w-2 rounded-full bg-ink-600" aria-hidden="true"></span>
                <div class="min-w-0 flex-1 space-y-2">
                  <div class="flex flex-wrap items-center gap-2"><button type="button" onclick={() => void openNote(note)} class="truncate text-left font-semibold text-ink-50 hover:text-ember-300">{note.title}</button><span class="text-sm text-ink-400">{note.updated}</span></div>
                  <p class="line-clamp-2 text-sm leading-6 text-ink-400">{note.preview}</p>
                  {#if note.tags.length > 0}<div class="flex flex-wrap gap-2">{#each note.tags as tag}<button type="button" onclick={() => selectedTag = tag} class="rounded-full bg-ink-800 px-2 py-0.5 text-sm text-ink-300 hover:bg-ink-700">#{tag}</button>{/each}</div>{/if}
                </div>
                <div class="flex shrink-0 items-center gap-2">
                  <Button variant="subtle" class="h-8 w-8 px-0" ariaLabel={`Pin ${note.title}`} onclick={() => void togglePin(note)}><Icon name="pin" class="h-4 w-4" /></Button>
                  <Button variant="secondary" onclick={() => void openNote(note)}>Open</Button>
                  <Button variant="danger" class="h-8 w-8 px-0" ariaLabel={`Delete ${note.title}`} onclick={() => askDelete(note.path)}><Icon name="trash" class="h-4 w-4" /></Button>
                </div>
              </div>
            {/each}
          </div>
        </div>
      {/each}
      {#if timeline.length === 0 && pinnedNotes.length === 0}
        <div class="rounded-lg border border-ink-700 bg-ink-900 px-4 py-8 text-center text-sm text-ink-400">No notes match the current filter.</div>
      {/if}
    </div>
  {/if}
</div>

{#if pendingDeletePath}
  <ConfirmDialog title="Delete this note?" message="This removes the note from LocalAide and from this computer. You cannot undo it." confirmLabel="Delete note" onConfirm={() => void confirmDelete()} onCancel={() => pendingDeletePath = null} />
{/if}
{#if showForgetAllConfirm}
  <ConfirmDialog title="Forget all notes?" message={`This deletes all ${notes.length} notes from LocalAide and from this computer. You cannot undo it.`} confirmLabel="Forget all" onConfirm={() => void executeForgetAll()} onCancel={() => showForgetAllConfirm = false} />
{/if}
