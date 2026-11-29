<script lang="ts">
  // Source control: hosts, repos, pull requests, reviews, merges, stacks.
  // GitHub is fully wired; GitLab, Bitbucket, Forgejo and Azure DevOps get
  // repos + PR list/detail/create/merge where their public API allows; the
  // per-host note says what is not wired, and GitCafe / Cursor report
  // "not yet" instead of pretending to connect. Local checkout shells out
  // to the system git. Tokens come from Settings → Source control and are
  // never shown here.
  import { onMount } from "svelte";
  import Button from "../components/Button.svelte";
  import EmptyState from "../components/EmptyState.svelte";
  import ErrorBanner from "../components/ErrorBanner.svelte";
  import Icon from "../components/Icon.svelte";
  import PageHeader from "../components/PageHeader.svelte";
  import StatusBadge from "../components/StatusBadge.svelte";
  import { api, errorMessage } from "../lib/api/client";
  import { screenRequest } from "../lib/nav.svelte";
  import type {
    DiscoveredRepo, PullRequest, PullRequestDetail, RepoRef,
    SourceControlHostPublic, SourceControlHostStatus, SourceControlRepo,
  } from "../lib/api/bindings";

  let hosts = $state<SourceControlHostPublic[]>([]);
  let statuses = $state<Record<string, SourceControlHostStatus>>({});
  let loading = $state(true);
  let error = $state<string | null>(null);
  let notice = $state<string | null>(null);
  let busy = $state(false);

  let selectedHostId = $state<string | null>(null);
  let repos = $state<SourceControlRepo[]>([]);
  let reposLoaded = $state(false);
  let selectedRepo = $state<RepoRef | null>(null);
  let prState = $state("open");
  let prs = $state<PullRequest[]>([]);
  let prsLoaded = $state(false);
  let detail = $state<PullRequestDetail | null>(null);

  // Discover a local checkout
  let folder = $state("");
  let discovered = $state<DiscoveredRepo | null>(null);

  // Create PR / publish repo forms
  let showCreatePr = $state(false);
  let prTitle = $state("");
  let prBody = $state("");
  let prHead = $state("");
  let prBase = $state("");
  let showPublish = $state(false);
  let newRepoName = $state("");
  let newRepoDesc = $state("");
  let newRepoPrivate = $state(true);

  // Review / comment / labels / reviewers
  let reviewEvent = $state("COMMENT");
  let reviewBody = $state("");
  let commentPath = $state("");
  let commentLine = $state("");
  let commentBody = $state("");
  let mergeMethod = $state("merge");
  let labelCandidates = $state<{ name: string; color: string | null }[]>([]);
  let pickedLabels = $state<string[]>([]);
  let reviewerCandidates = $state<{ login: string; avatar: string | null }[]>([]);
  let pickedReviewers = $state<string[]>([]);
  let stack = $state<PullRequest[] | null>(null);
  let stackNote = $state<string | null>(null);

  const selectedHost = $derived(hosts.find((h) => h.id === selectedHostId) ?? null);
  const canPr = $derived(selectedHost ? selectedHost.ops.includes("prs") : false);
  const canReview = $derived(selectedHost ? selectedHost.ops.includes("review") : false);
  const canMerge = $derived(selectedHost ? selectedHost.ops.includes("merge") : false);
  const canLabels = $derived(selectedHost ? selectedHost.ops.includes("labels") : false);
  const canStack = $derived(selectedHost ? selectedHost.ops.includes("stack") : false);

  const loadHosts = async () => {
    loading = true;
    error = null;
    try {
      hosts = await api.scHosts();
      if (!selectedHostId && hosts.length > 0) selectedHostId = hosts[0].id;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      loading = false;
    }
  };

  onMount(() => void loadHosts());

  const testHost = async (id: string) => {
    busy = true;
    error = null;
    try {
      statuses = { ...statuses, [id]: await api.scTest(id) };
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const loadRepos = async () => {
    if (!selectedHostId) return;
    busy = true;
    error = null;
    try {
      repos = await api.scRepos(selectedHostId);
      reposLoaded = true;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const pickRepo = async (repo: SourceControlRepo) => {
    selectedRepo = { owner: repo.owner, repo: repo.repo };
    detail = null;
    stack = null;
    await loadPrs();
  };

  const loadPrs = async () => {
    if (!selectedHostId || !selectedRepo) return;
    busy = true;
    error = null;
    try {
      prs = await api.scPrs(selectedHostId, selectedRepo, prState);
      prsLoaded = true;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const openPr = async (pr: PullRequest) => {
    if (!selectedHostId || !selectedRepo) return;
    busy = true;
    error = null;
    try {
      detail = await api.scPrDetail(selectedHostId, selectedRepo, pr.number);
      commentPath = detail.files[0]?.filename ?? "";
      pickedLabels = [...detail.labels];
      pickedReviewers = [...detail.reviewers];
      stack = null;
      if (canLabels) {
        try { labelCandidates = await api.scPrLabels(selectedHostId, selectedRepo, pr.number); } catch { labelCandidates = []; }
      }
      if (canReview) {
        try { reviewerCandidates = await api.scPrReviewers(selectedHostId, selectedRepo, pr.number); } catch { reviewerCandidates = []; }
      }
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const refreshDetail = async () => {
    if (detail) await openPr(detail);
  };

  const pickFolder = async () => {
    const picked = await api.pickFolder();
    if (picked) folder = picked;
  };

  const discover = async () => {
    if (!folder.trim()) return;
    busy = true;
    error = null;
    try {
      discovered = await api.scDiscover(folder.trim());
      if (discovered.identity) {
        selectedRepo = { owner: discovered.identity.owner, repo: discovered.identity.repo };
        const match = hosts.find((h) => h.provider === discovered!.provider_guess);
        if (match) {
          selectedHostId = match.id;
          detail = null;
          await loadPrs();
        }
        notice = `Found ${discovered.identity.owner}/${discovered.identity.repo} in this folder.`;
      } else {
        notice = "This folder is a git checkout, but its remote did not parse into a host repo.";
      }
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const createPr = async () => {
    if (!selectedHostId || !selectedRepo || !prTitle.trim() || !prHead.trim() || !prBase.trim()) return;
    busy = true;
    error = null;
    try {
      const pr = await api.scPrCreate(selectedHostId, selectedRepo, { title: prTitle.trim(), body: prBody.trim(), head: prHead.trim(), base: prBase.trim() });
      notice = `Pull request #${pr.number} created.`;
      showCreatePr = false;
      prTitle = ""; prBody = ""; prHead = ""; prBase = "";
      await loadPrs();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const publishRepo = async () => {
    if (!selectedHostId || !newRepoName.trim()) return;
    busy = true;
    error = null;
    try {
      const repo = await api.scRepoCreate(selectedHostId, { name: newRepoName.trim(), description: newRepoDesc.trim(), private: newRepoPrivate });
      notice = `Repository ${repo.full_name} created${repo.url ? ` — ${repo.url}` : ""}.`;
      showPublish = false;
      newRepoName = ""; newRepoDesc = "";
      await loadRepos();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const checkoutPr = async () => {
    if (!selectedHostId || !selectedRepo || !detail || !folder.trim()) return;
    busy = true;
    error = null;
    try {
      const out = await api.scPrCheckout(selectedHostId, selectedRepo, detail.number, folder.trim());
      notice = `Checked out ${out.branch} in ${out.folder}.`;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const submitReview = async () => {
    if (!selectedHostId || !selectedRepo || !detail) return;
    busy = true;
    error = null;
    try {
      const out = await api.scPrReview(selectedHostId, selectedRepo, detail.number, { event: reviewEvent, body: reviewBody.trim() });
      notice = `Review submitted (${out.state}).`;
      reviewBody = "";
      await refreshDetail();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const submitComment = async () => {
    if (!selectedHostId || !selectedRepo || !detail || !commentPath || !commentLine || !commentBody.trim()) return;
    busy = true;
    error = null;
    try {
      await api.scPrComment(selectedHostId, selectedRepo, detail.number, { body: commentBody.trim(), path: commentPath, line: Number(commentLine) });
      notice = `Inline comment left on ${commentPath}:${commentLine}.`;
      commentBody = "";
      await refreshDetail();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const mergePr = async () => {
    if (!selectedHostId || !selectedRepo || !detail) return;
    busy = true;
    error = null;
    try {
      const out = await api.scPrMerge(selectedHostId, selectedRepo, detail.number, { method: mergeMethod });
      notice = out.message;
      await refreshDetail();
      await loadPrs();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const updateBranch = async () => {
    if (!selectedHostId || !selectedRepo || !detail) return;
    busy = true;
    error = null;
    try {
      const out = await api.scPrAction(selectedHostId, selectedRepo, detail.number, "update-branch");
      notice = out.message;
      await refreshDetail();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const saveLabels = async () => {
    if (!selectedHostId || !selectedRepo || !detail) return;
    busy = true;
    error = null;
    try {
      const labels = await api.scPrSetLabels(selectedHostId, selectedRepo, detail.number, pickedLabels);
      notice = `Labels saved: ${labels.join(", ") || "none"}.`;
      await refreshDetail();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const saveReviewers = async () => {
    if (!selectedHostId || !selectedRepo || !detail) return;
    busy = true;
    error = null;
    try {
      const reviewers = await api.scPrSetReviewers(selectedHostId, selectedRepo, detail.number, pickedReviewers);
      notice = `Review requested from: ${reviewers.join(", ")}.`;
      await refreshDetail();
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const loadStack = async () => {
    if (!selectedHostId || !selectedRepo || !detail) return;
    busy = true;
    error = null;
    try {
      const out = await api.scStack(selectedHostId, selectedRepo, detail.number);
      stack = out.stack;
      stackNote = out.note;
    } catch (e: unknown) {
      error = errorMessage(e);
    } finally {
      busy = false;
    }
  };

  const rebaseStack = async () => {
    if (!stack || !folder.trim()) return;
    busy = true;
    error = null;
    try {
      const results = await api.scStackRebase(folder.trim(), stack.map((pr) => ({ branch: pr.head.ref, base: pr.base.ref })));
      const failed = results.find((r) => !r.ok);
      notice = failed
        ? `Rebase stopped at ${failed.branch}: ${failed.message}`
        : `Stack rebased: ${results.map((r) => r.branch).join(" → ")}.`;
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

  const inputCls = "mt-1 h-10 w-full rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none placeholder:text-ink-500 focus:border-edge";
  const stateTone = (state: string) => (state === "open" ? "ok" : state === "merged" ? "warn" : "idle") as "ok" | "warn" | "idle";
</script>

<div class="mx-auto max-w-4xl px-4 py-6 sm:px-6">
  <PageHeader title="Source control" description="Pull requests across your hosts. GitHub is fully wired; other hosts do what their public API allows, and say what they cannot." />
  {#if error}<div class="mb-4"><ErrorBanner message={error} onDismiss={() => error = null} /></div>{/if}
  {#if notice}<p class="mb-4 rounded-lg border border-ink-700 bg-ink-800/60 p-3 text-sm text-ink-200" role="status">{notice}</p>{/if}

  {#if loading}
    <div class="skeleton h-24"></div>
  {:else if hosts.length === 0}
    <EmptyState icon="git" title="No source-control hosts yet" description="Add a host in Settings → Source control first — a GitHub token, a GitLab token, or any of the other hosts — then come back here to list its pull requests.">
      {#snippet action()}<Button variant="primary" onclick={openSettings}>Open Source control settings</Button>{/snippet}
    </EmptyState>
  {:else}
    <section aria-label="Hosts">
      <h2 class="text-[15px] font-semibold text-ink-50">Hosts</h2>
      <div class="mt-2 space-y-2">
        {#each hosts as host (host.id)}
          {@const status = statuses[host.id]}
          <div class={`flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3.5 ${selectedHostId === host.id ? "border-edge bg-ink-900" : "border-ink-700 bg-ink-900"}`}>
            <button type="button" class="min-w-0 text-left" onclick={() => { selectedHostId = host.id; repos = []; reposLoaded = false; prs = []; prsLoaded = false; selectedRepo = null; detail = null; }}>
              <span class="block text-sm font-semibold text-ink-100">{host.label}</span>
              <span class="block text-sm text-ink-400">{host.provider}{host.username ? ` · ${host.username}` : ""}{host.has_token ? " · token saved" : " · no token"}</span>
              {#if !host.supported && host.note}<span class="mt-1 block text-sm text-amber-300">{host.note}</span>{/if}
              {#if host.supported && host.note}<span class="mt-1 block text-sm text-ink-500">{host.note}</span>{/if}
            </button>
            <span class="flex items-center gap-2">
              {#if status}<StatusBadge label={status.ok ? `Connected${status.who ? ` as ${status.who}` : ""}` : (status.error ?? "Not connected")} tone={status.ok ? "ok" : "bad"} dot={status.ok} />{/if}
              <Button variant="secondary" disabled={busy || !host.supported} onclick={() => void testHost(host.id)}>Test</Button>
            </span>
          </div>
        {/each}
      </div>
    </section>

    <section class="mt-8" aria-label="Discover a local checkout">
      <h2 class="text-[15px] font-semibold text-ink-50">Find a repo from a folder</h2>
      <p class="mt-1 text-sm text-ink-400">Reads the folder's git remotes and works out which host repo it is.</p>
      <div class="mt-3 flex flex-wrap gap-2">
        <input aria-label="Local folder" bind:value={folder} placeholder="/path/to/a/checkout" class={`${inputCls} mt-0 min-w-64 flex-1`} />
        <Button variant="secondary" onclick={() => void pickFolder()}>Choose folder</Button>
        <Button variant="primary" disabled={busy || !folder.trim()} onclick={() => void discover()}>Discover</Button>
      </div>
      {#if discovered}
        <div class="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-4 text-sm leading-6 text-ink-300">
          <p><span class="text-ink-100">Folder:</span> {discovered.folder}</p>
          <p><span class="text-ink-100">Branch:</span> {discovered.branch ?? "—"}</p>
          {#each discovered.remotes as remote (remote.name)}
            <p><span class="text-ink-100">{remote.name}:</span> {remote.url}{remote.identity ? ` → ${remote.identity.owner}/${remote.identity.repo}` : " (not a host URL)"}</p>
          {/each}
        </div>
      {/if}
    </section>

    {#if selectedHost}
      <section class="mt-8" aria-label="Repositories">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h2 class="text-[15px] font-semibold text-ink-50">Repositories on {selectedHost.label}</h2>
          <span class="flex gap-2">
            <Button variant="secondary" disabled={busy} onclick={() => void loadRepos()}>{reposLoaded ? "Reload" : "Load repositories"}</Button>
            <Button variant="secondary" disabled={busy || !["github", "gitlab", "bitbucket", "forgejo"].includes(selectedHost.provider)} onclick={() => (showPublish = !showPublish)}>Publish a new repo</Button>
          </span>
        </div>
        {#if showPublish}
          <div class="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
            <div class="grid gap-3 sm:grid-cols-2">
              <label class="text-sm text-ink-400">Name<input bind:value={newRepoName} placeholder="my-new-repo" class={inputCls} /></label>
              <label class="text-sm text-ink-400">Description<input bind:value={newRepoDesc} placeholder="What it is for" class={inputCls} /></label>
            </div>
            <label class="mt-3 flex items-center gap-2 text-sm text-ink-300"><input type="checkbox" bind:checked={newRepoPrivate} class="h-4 w-4 accent-orange-400" /> Private</label>
            <div class="mt-4 flex justify-end gap-2">
              <Button variant="subtle" onclick={() => (showPublish = false)}>Cancel</Button>
              <Button variant="primary" disabled={busy || !newRepoName.trim()} onclick={() => void publishRepo()}>Create repository</Button>
            </div>
          </div>
        {/if}
        {#if reposLoaded}
          {#if repos.length === 0}
            <p class="mt-3 text-sm text-ink-400">No repositories found on this host.</p>
          {:else}
            <div class="mt-3 grid gap-2 sm:grid-cols-2">
              {#each repos as repo (repo.id)}
                <button type="button" class={`rounded-lg border p-3 text-left ${selectedRepo?.owner === repo.owner && selectedRepo?.repo === repo.repo ? "border-edge bg-ink-900" : "border-ink-700 bg-ink-900"}`} onclick={() => void pickRepo(repo)}>
                  <span class="block truncate text-sm font-semibold text-ink-100">{repo.full_name}</span>
                  <span class="block truncate text-sm text-ink-400">{repo.description ?? (repo.private ? "Private" : "Public")}{repo.default_branch ? ` · ${repo.default_branch}` : ""}</span>
                </button>
              {/each}
            </div>
          {/if}
        {/if}
      </section>

      {#if selectedRepo}
        <section class="mt-8" aria-label="Pull requests">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <h2 class="text-[15px] font-semibold text-ink-50">Pull requests · {selectedRepo.owner}/{selectedRepo.repo}</h2>
            <span class="flex items-center gap-2">
              <select aria-label="Pull request state" bind:value={prState} onchange={() => void loadPrs()} class="h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge">
                <option value="open">Open</option>
                <option value="merged">Merged</option>
                <option value="closed">Closed</option>
                <option value="all">All</option>
              </select>
              <Button variant="secondary" disabled={busy || !canPr} onclick={() => (showCreatePr = !showCreatePr)}>New pull request</Button>
            </span>
          </div>
          {#if !canPr}
            <p class="mt-3 text-sm text-amber-300">{selectedHost.provider === "gitcafe" || selectedHost.provider === "cursor-origin" ? "This host has no pull-request API LocalAide can call — check out its branches locally instead." : "Pull requests are not wired for this host yet."}</p>
          {:else if showCreatePr}
            <div class="mt-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
              <div class="grid gap-3 sm:grid-cols-2">
                <label class="text-sm text-ink-400 sm:col-span-2">Title<input bind:value={prTitle} placeholder="Short summary" class={inputCls} /></label>
                <label class="text-sm text-ink-400 sm:col-span-2">Body<textarea bind:value={prBody} rows={3} placeholder="What this changes and why" class={`${inputCls} h-auto py-2`}></textarea></label>
                <label class="text-sm text-ink-400">Head branch<input bind:value={prHead} placeholder="feature/my-change" class={inputCls} /></label>
                <label class="text-sm text-ink-400">Base branch<input bind:value={prBase} placeholder="main" class={inputCls} /></label>
              </div>
              <div class="mt-4 flex justify-end gap-2">
                <Button variant="subtle" onclick={() => (showCreatePr = false)}>Cancel</Button>
                <Button variant="primary" disabled={busy || !prTitle.trim() || !prHead.trim() || !prBase.trim()} onclick={() => void createPr()}>Create pull request</Button>
              </div>
            </div>
          {/if}
          {#if prsLoaded}
            {#if prs.length === 0}
              <p class="mt-3 text-sm text-ink-400">No {prState} pull requests here.</p>
            {:else}
              <div class="mt-3 space-y-2">
                {#each prs as pr (pr.id)}
                  <button type="button" class={`w-full rounded-lg border p-3.5 text-left ${detail?.number === pr.number ? "border-edge bg-ink-900" : "border-ink-700 bg-ink-900"}`} onclick={() => void openPr(pr)}>
                    <span class="flex flex-wrap items-center gap-2">
                      <StatusBadge label={pr.state} tone={stateTone(pr.state)} dot={pr.state === "open"} />
                      {#if pr.draft}<StatusBadge label="Draft" tone="idle" />{/if}
                      <span class="text-sm font-semibold text-ink-100">#{pr.number} {pr.title}</span>
                    </span>
                    <span class="mt-1 block text-sm text-ink-400">{pr.author ?? "unknown"} · {pr.head.ref} → {pr.base.ref}{pr.url ? ` · ${pr.url}` : ""}</span>
                  </button>
                {/each}
              </div>
            {/if}
          {:else}
            <p class="mt-3 text-sm text-ink-400">Pick a repository above to list its pull requests.</p>
          {/if}
        </section>
      {/if}

      {#if detail}
        <section class="mt-8 rounded-lg border border-ink-700 bg-ink-900 p-4" aria-label="Pull request detail">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div class="min-w-0">
              <h3 class="text-base font-semibold text-ink-50">#{detail.number} {detail.title}</h3>
              <p class="mt-1 text-sm text-ink-400">{detail.author ?? "unknown"} · {detail.head.ref} → {detail.base.ref} · {detail.head.sha ? detail.head.sha.slice(0, 7) : ""}</p>
            </div>
            <span class="flex gap-2">
              <StatusBadge label={detail.state} tone={stateTone(detail.state)} dot={detail.state === "open"} />
              <StatusBadge label={detail.checks.state === "none" ? "No checks" : `Checks: ${detail.checks.state}`} tone={detail.checks.state === "failed" ? "bad" : detail.checks.state === "passed" ? "ok" : detail.checks.state === "pending" ? "warn" : "idle"} dot={detail.checks.state === "pending"} />
            </span>
          </div>
          {#if detail.body}<p class="mt-3 whitespace-pre-wrap text-sm leading-6 text-ink-300">{detail.body}</p>{/if}

          {#if detail.checks.items.length > 0}
            <h4 class="mt-5 text-sm font-semibold text-ink-50">Checks ({detail.checks.passed}/{detail.checks.total} passed)</h4>
            <ul class="mt-2 space-y-1 text-sm text-ink-300">
              {#each detail.checks.items as check (check.name)}
                <li class="flex items-center gap-2"><Icon name={check.conclusion === "success" ? "check" : check.conclusion === "failure" || check.conclusion === "cancelled" ? "alert" : "clock"} class="h-4 w-4 shrink-0" />{check.name} — {check.conclusion ?? check.status}</li>
              {/each}
            </ul>
          {/if}

          <h4 class="mt-5 text-sm font-semibold text-ink-50">Files ({detail.files.length})</h4>
          {#if detail.files.length === 0}
            <p class="mt-2 text-sm text-ink-400">No file changes reported for this pull request.</p>
          {:else}
            <ul class="mt-2 space-y-1">
              {#each detail.files as file (file.filename)}
                <li class="rounded-md border border-ink-800 bg-ink-950 px-3 py-2 text-sm">
                  <span class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-mono text-ink-200">{file.filename}</span>
                    <span class="text-ink-400">{file.status ?? ""}{file.additions !== null ? ` · +${file.additions} −${file.deletions ?? 0}` : ""}</span>
                  </span>
                  {#if file.patch}<details class="mt-2"><summary class="cursor-pointer text-ink-400">Diff</summary><pre class="mt-2 overflow-x-auto whitespace-pre-wrap font-mono text-xs leading-5 text-ink-300">{file.patch}</pre></details>{/if}
                </li>
              {/each}
            </ul>
          {/if}

          <div class="mt-5 flex flex-wrap gap-2">
            <Button variant="secondary" disabled={busy || !folder.trim()} onclick={() => void checkoutPr()}>Check out this branch</Button>
            {#if canMerge}
              <select aria-label="Merge method" bind:value={mergeMethod} class="h-9 rounded-md border border-ink-700 bg-ink-900 px-2 text-sm text-ink-100 outline-none focus:border-edge">
                <option value="merge">Merge</option>
                <option value="squash">Squash</option>
                <option value="rebase">Rebase</option>
              </select>
              <Button variant="primary" disabled={busy || detail.state !== "open"} onclick={() => void mergePr()}>Merge</Button>
              <Button variant="secondary" disabled={busy || detail.state !== "open"} onclick={() => void updateBranch()}>Update branch</Button>
            {/if}
          </div>
          {#if !folder.trim()}<p class="mt-2 text-sm text-ink-500">Choose a folder above to check this branch out locally.</p>{/if}
          {#if canMerge}<p class="mt-2 text-sm text-ink-500">Auto-merge is not wired — it needs the host's GraphQL API.</p>{/if}

          {#if canReview}
            <h4 class="mt-6 text-sm font-semibold text-ink-50">Review</h4>
            <div class="mt-2 grid gap-3 sm:grid-cols-[10rem_1fr]">
              <select aria-label="Review verdict" bind:value={reviewEvent} class="h-10 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
                <option value="COMMENT">Comment</option>
                <option value="APPROVE">Approve</option>
                <option value="REQUEST_CHANGES">Request changes</option>
              </select>
              <input aria-label="Review comment" bind:value={reviewBody} placeholder="Review comment (optional for approve)" class={inputCls} />
            </div>
            <div class="mt-3 flex justify-end"><Button variant="primary" disabled={busy} onclick={() => void submitReview()}>Submit review</Button></div>

            <h4 class="mt-6 text-sm font-semibold text-ink-50">Inline comment</h4>
            <div class="mt-2 grid gap-3 sm:grid-cols-[1fr_6rem]">
              <select aria-label="File to comment on" bind:value={commentPath} class="h-10 rounded-md border border-ink-700 bg-ink-950 px-3 text-sm text-ink-100 outline-none focus:border-edge">
                {#each detail.files as file (file.filename)}<option value={file.filename}>{file.filename}</option>{/each}
              </select>
              <input aria-label="Line number" bind:value={commentLine} inputmode="numeric" placeholder="Line" class={inputCls} />
            </div>
            <textarea aria-label="Inline comment" bind:value={commentBody} rows={2} placeholder="Comment on that line" class={`${inputCls} mt-3 h-auto py-2`}></textarea>
            <div class="mt-3 flex justify-end"><Button variant="primary" disabled={busy || !commentBody.trim() || !commentLine} onclick={() => void submitComment()}>Comment on line</Button></div>
          {:else if selectedHost}
            <p class="mt-5 text-sm text-ink-500">Reviews are wired for GitHub first — {selectedHost.label} says what it cannot do in its host note above.</p>
          {/if}

          {#if canLabels && labelCandidates.length > 0}
            <h4 class="mt-6 text-sm font-semibold text-ink-50">Labels</h4>
            <div class="mt-2 flex flex-wrap gap-2">
              {#each labelCandidates as label (label.name)}
                <label class="flex items-center gap-1.5 rounded-full border border-ink-700 px-3 py-1 text-sm text-ink-200">
                  <input type="checkbox" class="h-4 w-4 accent-orange-400" checked={pickedLabels.includes(label.name)} onchange={(e) => { pickedLabels = e.currentTarget.checked ? [...pickedLabels, label.name] : pickedLabels.filter((l) => l !== label.name); }} />
                  {label.name}
                </label>
              {/each}
            </div>
            <div class="mt-3 flex justify-end"><Button variant="secondary" disabled={busy} onclick={() => void saveLabels()}>Save labels</Button></div>
          {/if}

          {#if canReview && reviewerCandidates.length > 0}
            <h4 class="mt-6 text-sm font-semibold text-ink-50">Reviewers</h4>
            <div class="mt-2 flex flex-wrap gap-2">
              {#each reviewerCandidates as reviewer (reviewer.login)}
                <label class="flex items-center gap-1.5 rounded-full border border-ink-700 px-3 py-1 text-sm text-ink-200">
                  <input type="checkbox" class="h-4 w-4 accent-orange-400" checked={pickedReviewers.includes(reviewer.login)} onchange={(e) => { pickedReviewers = e.currentTarget.checked ? [...pickedReviewers, reviewer.login] : pickedReviewers.filter((r) => r !== reviewer.login); }} />
                  {reviewer.login}
                </label>
              {/each}
            </div>
            <div class="mt-3 flex justify-end"><Button variant="secondary" disabled={busy} onclick={() => void saveReviewers()}>Request review</Button></div>
          {/if}

          {#if canStack}
            <h4 class="mt-6 text-sm font-semibold text-ink-50">Stack</h4>
            {#if !stack}
              <div class="mt-2"><Button variant="secondary" disabled={busy} onclick={() => void loadStack()}>Show stack</Button></div>
            {:else}
              {#if stackNote}<p class="mt-2 text-sm text-ink-400">{stackNote}</p>{/if}
              <ol class="mt-2 space-y-1">
                {#each stack as pr (pr.id)}
                  <li class={`rounded-md border px-3 py-2 text-sm ${pr.number === detail.number ? "border-edge text-ink-100" : "border-ink-800 text-ink-300"}`}>#{pr.number} {pr.title} <span class="text-ink-500">({pr.head.ref} → {pr.base.ref})</span></li>
                {/each}
              </ol>
              <div class="mt-3 flex flex-wrap items-center gap-2">
                <Button variant="secondary" disabled={busy || !folder.trim() || stack.length < 2} onclick={() => void rebaseStack()}>Rebase stack locally</Button>
                {#if !folder.trim()}<span class="text-sm text-ink-500">Choose a folder above first.</span>{/if}
              </div>
            {/if}
          {/if}
        </section>
      {/if}
    {/if}
  {/if}
</div>
