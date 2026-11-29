// Slice 8: source control — the host clients.
// GitHub first and fully working (repos, PRs, review, merge, labels,
// reviewers, checks, stacks); GitLab, Bitbucket, Forgejo and Azure DevOps
// get real API clients where their public API allows with a token;
// GitCafe and Cursor-origin have no callable public API, so they report
// "not yet" and only local git checkout works for them. Local git work
// shells out to the system `git` (the same binary the repo already relies
// on); there is no second git implementation.
//
// The token comes from `source_control.hosts` (slice 4's contract) and is
// only ever sent as an Authorization header to that host's own API. It is
// never logged, never put in an error message, and never embedded in code.

import { execFile } from "node:child_process";
import fs from "node:fs";
import { AppError } from "../core/errors.mjs";
import { loadConfig } from "../core/config.mjs";
import {
  hostApiBase, hostSupport, parseRemoteUrl, parseRemotes, providerForHost, PROVIDER_LABELS,
} from "./slice8.mjs";

const bad = (message) => { throw AppError.invalidInput(message); };
const cleanStr = (value, max) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= max ? trimmed : null;
};
const enc = (value) => encodeURIComponent(String(value ?? ""));

/** The saved host, or a plain NOT_FOUND. The token is never returned. */
export function getHost(hostId) {
  const hosts = loadConfig().source_control?.hosts ?? [];
  const host = hosts.find((h) => h.id === String(hostId ?? ""));
  if (!host) throw AppError.notFound("That source-control host is no longer saved.");
  return host;
}

/** Public host facts for the UI — token never leaves the backend. */
export function hostPublic(host) {
  const support = hostSupport(host);
  return {
    id: host.id,
    provider: host.provider,
    label: host.label,
    base_url: host.base_url ?? null,
    username: host.username ?? null,
    has_token: Boolean(host.token),
    supported: support.supported,
    ops: support.ops ?? [],
    note: support.reason ?? support.note ?? null,
  };
}

function authHeaders(host) {
  const token = String(host.token ?? "");
  // GitHub's public endpoints answer without a token (60 requests/hour),
  // so public repos and pull requests read fine token-less; anything that
  // writes, and every other host, still needs one.
  if (!token) {
    if (host.provider === "github") return {};
    bad(`Add a token to “${host.label}” in Settings → Source control first.`);
  }
  if (host.provider === "azure") {
    return { Authorization: `Basic ${Buffer.from(`:${token}`).toString("base64")}` };
  }
  return { Authorization: `Bearer ${token}` };
}

/** One host API call. Non-2xx becomes a plain message from the host. */
async function apiFetch(host, path, { method = "GET", body = null, accept = "application/vnd.github+json" } = {}) {
  const base = hostApiBase(host);
  if (!base) bad(`${PROVIDER_LABELS[host.provider] ?? host.provider} has no API LocalAide can call yet.`);
  const url = `${base}${path}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        ...authHeaders(host),
        Accept: accept,
        "Content-Type": "application/json",
        "User-Agent": "LocalAide",
      },
      body: body ? JSON.stringify(body) : null,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new AppError("SC_UNAVAILABLE", `Could not reach ${host.label} (${e?.name === "TimeoutError" ? "timed out" : "check the connection"}).`, { retryable: true });
  }
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!response.ok) {
    const message = typeof data?.message === "string" ? data.message
      : typeof data?.error?.message === "string" ? data.error.message
      : typeof data?.error === "string" ? data.error
      : `The host answered ${response.status}.`;
    throw new AppError("SC_HOST_ERROR", `${host.label}: ${message.slice(0, 200)}`);
  }
  return data;
}

/** Public (unauthenticated) GET against a host API — for public repos. */
async function publicFetch(base, path) {
  const response = await fetch(`${base}${path}`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "LocalAide" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) return null;
  try { return await response.json(); } catch { return null; }
}

const repoRef = (repo) => {
  const owner = cleanStr(repo?.owner, 200);
  const name = cleanStr(repo?.repo, 200);
  if (!owner || !name) bad("Pick a repository first.");
  return { owner, repo: name };
};

// ---- Connection test -----------------------------------------------------

export async function scTest(hostId) {
  const host = getHost(hostId);
  const support = hostSupport(host);
  if (!support.supported) return { ...hostPublic(host), ok: false, checked_at: Math.floor(Date.now() / 1000) };
  // No token on GitHub still reads public data: check the rate limit
  // endpoint and say so, instead of failing the test outright.
  if (!host.token && host.provider === "github") {
    try {
      const limit = await publicFetch("https://api.github.com", "/rate_limit");
      const remaining = limit?.rate?.remaining;
      return { ...hostPublic(host), ok: true, who: remaining === undefined ? "Public reads only (no token)" : `Public reads only (no token, ${remaining} requests left this hour)`, checked_at: Math.floor(Date.now() / 1000) };
    } catch (e) {
      return { ...hostPublic(host), ok: false, error: e?.message ?? "Could not reach GitHub.", checked_at: Math.floor(Date.now() / 1000) };
    }
  }
  try {
    let who = null;
    if (host.provider === "github") who = await apiFetch(host, "/user");
    else if (host.provider === "gitlab") who = await apiFetch(host, "/user");
    else if (host.provider === "bitbucket") who = await apiFetch(host, "/user");
    else if (host.provider === "forgejo") who = await apiFetch(host, "/user");
    else if (host.provider === "azure") who = await apiFetch(host, "/_apis/projects?api-version=7.1");
    const name = who?.login ?? who?.username ?? who?.nickname ?? who?.display_name ?? who?.value?.[0]?.name ?? host.username ?? "Connected";
    return { ...hostPublic(host), ok: true, who: String(name), checked_at: Math.floor(Date.now() / 1000) };
  } catch (e) {
    if (e instanceof AppError) return { ...hostPublic(host), ok: false, error: e.message, checked_at: Math.floor(Date.now() / 1000) };
    throw e;
  }
}

// ---- Repos ----------------------------------------------------------------

function normalizeRepo(provider, raw) {
  if (provider === "gitlab") {
    return { id: String(raw.id), owner: String(raw.namespace?.full_path ?? ""), repo: String(raw.path ?? raw.name ?? ""), full_name: String(raw.path_with_namespace ?? ""), description: raw.description ?? null, private: raw.visibility === "private", url: raw.web_url ?? null, default_branch: raw.default_branch ?? null };
  }
  if (provider === "bitbucket") {
    return { id: String(raw.uuid ?? raw.slug), owner: String(raw.workspace?.slug ?? ""), repo: String(raw.slug ?? ""), full_name: String(raw.full_name ?? ""), description: raw.description ?? null, private: raw.is_private === true, url: raw.links?.html?.href ?? null, default_branch: raw.mainbranch?.name ?? null };
  }
  if (provider === "azure") {
    return { id: String(raw.id), owner: String(raw.project?.name ?? ""), repo: String(raw.name ?? ""), full_name: `${raw.project?.name ?? ""}/${raw.name ?? ""}`, description: null, private: true, url: raw.remoteUrl ?? raw.url ?? null, default_branch: raw.defaultBranch ?? null };
  }
  // github + forgejo share the shape
  return { id: String(raw.id), owner: String(raw.owner?.login ?? raw.owner ?? ""), repo: String(raw.name ?? ""), full_name: String(raw.full_name ?? ""), description: raw.description ?? null, private: raw.private === true, url: raw.html_url ?? null, default_branch: raw.default_branch ?? null };
}

export async function scRepos(hostId) {
  const host = getHost(hostId);
  const p = host.provider;
  if (p === "github") {
    const rows = await apiFetch(host, "/user/repos?per_page=100&sort=updated");
    return (Array.isArray(rows) ? rows : []).map((r) => normalizeRepo(p, r));
  }
  if (p === "gitlab") {
    const rows = await apiFetch(host, "/projects?membership=true&per_page=100&order_by=last_activity_at");
    return (Array.isArray(rows) ? rows : []).map((r) => normalizeRepo(p, r));
  }
  if (p === "bitbucket") {
    const who = await apiFetch(host, "/user");
    const ws = who?.username;
    if (!ws) bad("Bitbucket did not return a workspace for this account.");
    const page = await apiFetch(host, `/repositories/${enc(ws)}?pagelen=100&sort=-updated_on`);
    return (Array.isArray(page?.values) ? page.values : []).map((r) => normalizeRepo(p, r));
  }
  if (p === "forgejo") {
    const rows = await apiFetch(host, "/user/repos?limit=100");
    return (Array.isArray(rows) ? rows : []).map((r) => normalizeRepo(p, r));
  }
  if (p === "azure") {
    const projects = await apiFetch(host, "/_apis/projects?api-version=7.1");
    const out = [];
    for (const project of projects?.value ?? []) {
      const repos = await apiFetch(host, `/${enc(project.name)}/_apis/git/repositories?api-version=7.1`);
      for (const r of repos?.value ?? []) out.push(normalizeRepo(p, { ...r, project }));
    }
    return out;
  }
  bad(`${PROVIDER_LABELS[p] ?? p} has no repository listing LocalAide can call yet.`);
}

// ---- Pull requests -------------------------------------------------------

const PR_STATE = { open: "open", merged: "merged", closed: "closed", all: "all" };

function normalizePr(provider, raw, hostId) {
  if (provider === "gitlab") {
    return { provider, host_id: hostId, number: raw.iid, id: String(raw.id), title: raw.title ?? "", body: raw.description ?? "", state: raw.state === "merged" ? "merged" : raw.state === "opened" ? "open" : "closed", draft: raw.draft === true || raw.work_in_progress === true, author: raw.author?.username ?? null, created_at: raw.created_at ?? null, updated_at: raw.updated_at ?? null, head: { ref: raw.source_branch ?? "", sha: raw.sha ?? "" }, base: { ref: raw.target_branch ?? "", sha: "" }, url: raw.web_url ?? null, labels: Array.isArray(raw.labels) ? raw.labels : [], reviewers: (raw.reviewers ?? []).map((r) => r.username), additions: null, deletions: null, changed_files: null };
  }
  if (provider === "bitbucket") {
    return { provider, host_id: hostId, number: raw.id, id: String(raw.id), title: raw.title ?? "", body: raw.description ?? "", state: raw.state === "OPEN" ? "open" : raw.state === "MERGED" ? "merged" : "closed", draft: raw.draft === true, author: raw.author?.nickname ?? null, created_at: raw.created_on ?? null, updated_at: raw.updated_on ?? null, head: { ref: raw.source?.branch?.name ?? "", sha: raw.source?.commit?.hash ?? "" }, base: { ref: raw.destination?.branch?.name ?? "", sha: "" }, url: raw.links?.html?.href ?? null, labels: [], reviewers: (raw.reviewers ?? []).map((r) => r.nickname), additions: null, deletions: null, changed_files: null };
  }
  if (provider === "azure") {
    const status = String(raw.status ?? "").toLowerCase();
    return { provider, host_id: hostId, number: raw.pullRequestId, id: String(raw.pullRequestId), title: raw.title ?? "", body: raw.description ?? "", state: status === "completed" ? "merged" : status === "abandoned" ? "closed" : "open", draft: raw.isDraft === true, author: raw.createdBy?.displayName ?? null, created_at: raw.creationDate ?? null, updated_at: null, head: { ref: String(raw.sourceRefName ?? "").replace("refs/heads/", ""), sha: raw.lastMergeSourceCommit?.commitId ?? "" }, base: { ref: String(raw.targetRefName ?? "").replace("refs/heads/", ""), sha: "" }, url: raw.url ?? null, labels: (raw.labels ?? []).map((l) => l.name), reviewers: (raw.reviewers ?? []).map((r) => r.displayName), additions: null, deletions: null, changed_files: null };
  }
  // github + forgejo
  return { provider, host_id: hostId, number: raw.number, id: String(raw.id ?? raw.number), title: raw.title ?? "", body: raw.body ?? "", state: raw.merged_at ? "merged" : raw.state === "open" ? "open" : "closed", draft: raw.draft === true, author: raw.user?.login ?? null, created_at: raw.created_at ?? null, updated_at: raw.updated_at ?? null, head: { ref: raw.head?.ref ?? "", sha: raw.head?.sha ?? "" }, base: { ref: raw.base?.ref ?? "", sha: raw.base?.sha ?? "" }, url: raw.html_url ?? null, labels: (raw.labels ?? []).map((l) => l.name ?? l), reviewers: (raw.requested_reviewers ?? []).map((r) => r.login), additions: raw.additions ?? null, deletions: raw.deletions ?? null, changed_files: raw.changed_files ?? null };
}

export async function scPrs(hostId, repo, state = "open") {
  const host = getHost(hostId);
  const { owner, repo: name } = repoRef(repo);
  const wanted = PR_STATE[state] ?? "open";
  const p = host.provider;
  if (p === "github" || p === "forgejo") {
    const query = p === "github"
      ? `/repos/${enc(owner)}/${enc(name)}/pulls?state=${wanted === "merged" ? "closed" : wanted}&per_page=100`
      : `/repos/${enc(owner)}/${enc(name)}/pulls?state=${wanted}&limit=100`;
    const rows = await apiFetch(host, query);
    return (Array.isArray(rows) ? rows : [])
      .map((r) => normalizePr(p, r, host.id))
      .filter((pr) => wanted === "all" || pr.state === wanted);
  }
  if (p === "gitlab") {
    const id = enc(`${owner}/${name}`);
    const rows = await apiFetch(host, `/projects/${id}/merge_requests?state=${wanted === "open" ? "opened" : wanted}&per_page=100`);
    return (Array.isArray(rows) ? rows : []).map((r) => normalizePr(p, r, host.id));
  }
  if (p === "bitbucket") {
    const bbState = wanted === "open" ? "OPEN" : wanted === "merged" ? "MERGED" : wanted === "closed" ? "DECLINED" : "OPEN";
    const page = await apiFetch(host, `/repositories/${enc(owner)}/${enc(name)}/pullrequests?state=${bbState}&pagelen=100`);
    return (Array.isArray(page?.values) ? page.values : []).map((r) => normalizePr(p, r, host.id));
  }
  if (p === "azure") {
    const azState = wanted === "open" ? "active" : wanted === "merged" ? "completed" : wanted === "closed" ? "abandoned" : "all";
    const rows = await apiFetch(host, `/${enc(owner)}/_apis/git/repositories/${enc(name)}/pullrequests?searchCriteria.status=${azState}&api-version=7.1`);
    return (Array.isArray(rows?.value) ? rows.value : []).map((r) => normalizePr(p, r, host.id));
  }
  bad(`${PROVIDER_LABELS[p] ?? p} has no pull-request listing LocalAide can call yet.`);
}

export async function scPrDetail(hostId, repo, number) {
  const host = getHost(hostId);
  const { owner, repo: name } = repoRef(repo);
  const num = Number(number);
  if (!Number.isFinite(num) || num <= 0) bad("That pull request number is not valid.");
  const p = host.provider;
  if (p === "github") {
    const base = `/repos/${enc(owner)}/${enc(name)}`;
    const pr = await apiFetch(host, `${base}/pulls/${num}`);
    const [files, runs] = await Promise.all([
      apiFetch(host, `${base}/pulls/${num}/files?per_page=100`),
      pr.head?.sha ? apiFetch(host, `${base}/commits/${pr.head.sha}/check-runs?per_page=100`).catch(() => null) : null,
    ]);
    const detail = normalizePr(p, pr, host.id);
    detail.files = (Array.isArray(files) ? files : []).map((f) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch ?? null }));
    detail.checks = summarizeGithubChecks(runs);
    detail.comments_count = pr.comments ?? 0;
    detail.review_comments_count = pr.review_comments ?? 0;
    detail.mergeable = pr.mergeable ?? null;
    return detail;
  }
  if (p === "forgejo") {
    const base = `/repos/${enc(owner)}/${enc(name)}`;
    const [pr, files] = await Promise.all([
      apiFetch(host, `${base}/pulls/${num}`),
      apiFetch(host, `${base}/pulls/${num}/files`).catch(() => []),
    ]);
    const detail = normalizePr(p, pr, host.id);
    detail.files = (Array.isArray(files) ? files : []).map((f) => ({ filename: f.filename, status: f.status ?? null, additions: f.additions ?? null, deletions: f.deletions ?? null, patch: f.patch ?? null }));
    detail.checks = { state: "none", total: 0, passed: 0, failed: 0, pending: 0, items: [] };
    return detail;
  }
  if (p === "gitlab") {
    const id = enc(`${owner}/${name}`);
    const [mr, changes, pipelines] = await Promise.all([
      apiFetch(host, `/projects/${id}/merge_requests/${num}`),
      apiFetch(host, `/projects/${id}/merge_requests/${num}/changes`).catch(() => null),
      apiFetch(host, `/projects/${id}/merge_requests/${num}/pipelines?per_page=20`).catch(() => []),
    ]);
    const detail = normalizePr(p, mr, host.id);
    detail.files = (changes?.changes ?? []).map((c) => ({ filename: c.new_path ?? c.old_path, status: c.new_file ? "added" : c.deleted_file ? "removed" : "modified", additions: null, deletions: null, patch: c.diff ?? null }));
    const runs = Array.isArray(pipelines) ? pipelines : [];
    detail.checks = {
      state: runs.length === 0 ? "none" : runs.some((r) => r.status === "failed" || r.status === "canceled") ? "failed" : runs.some((r) => r.status === "running" || r.status === "pending") ? "pending" : "passed",
      total: runs.length, passed: runs.filter((r) => r.status === "success").length,
      failed: runs.filter((r) => r.status === "failed" || r.status === "canceled").length,
      pending: runs.filter((r) => r.status === "running" || r.status === "pending").length,
      items: runs.map((r) => ({ name: `Pipeline #${r.id}`, status: r.status, conclusion: r.status, url: r.web_url ?? null })),
    };
    return detail;
  }
  if (p === "bitbucket") {
    const base = `/repositories/${enc(owner)}/${enc(name)}/pullrequests/${num}`;
    const [pr, stat] = await Promise.all([
      apiFetch(host, base),
      apiFetch(host, `${base}/diffstat`).catch(() => null),
    ]);
    const detail = normalizePr(p, pr, host.id);
    detail.files = (stat?.values ?? []).map((f) => ({ filename: f.new?.path ?? f.old?.path ?? "", status: f.status, additions: f.lines_added ?? null, deletions: f.lines_removed ?? null, patch: null }));
    detail.checks = { state: "none", total: 0, passed: 0, failed: 0, pending: 0, items: [] };
    return detail;
  }
  if (p === "azure") {
    const pr = await apiFetch(host, `/${enc(owner)}/_apis/git/repositories/${enc(name)}/pullrequests/${num}?api-version=7.1`);
    const detail = normalizePr(p, pr, host.id);
    detail.files = [];
    detail.checks = { state: "none", total: 0, passed: 0, failed: 0, pending: 0, items: [] };
    return detail;
  }
  bad(`${PROVIDER_LABELS[p] ?? p} has no pull-request detail LocalAide can call yet.`);
}

function summarizeGithubChecks(runs) {
  const items = (runs?.check_runs ?? []).map((r) => ({
    name: r.name, status: r.status, conclusion: r.conclusion ?? null, url: r.html_url ?? null,
  }));
  const failed = items.filter((i) => i.conclusion === "failure" || i.conclusion === "cancelled" || i.conclusion === "timed_out").length;
  const pending = items.filter((i) => i.status === "queued" || i.status === "in_progress" || i.status === "waiting").length;
  const passed = items.filter((i) => i.conclusion === "success" || i.conclusion === "skipped" || i.conclusion === "neutral").length;
  return {
    state: items.length === 0 ? "none" : failed > 0 ? "failed" : pending > 0 ? "pending" : "passed",
    total: items.length, passed, failed, pending, items,
  };
}

export async function scPrChecks(hostId, repo, number) {
  const detail = await scPrDetail(hostId, repo, number);
  return detail.checks ?? { state: "none", total: 0, passed: 0, failed: 0, pending: 0, items: [] };
}

export async function scPrCreate(hostId, repo, input) {
  const host = getHost(hostId);
  const { owner, repo: name } = repoRef(repo);
  const title = cleanStr(input?.title, 200);
  if (!title) bad("Give the pull request a title.");
  const body = cleanStr(input?.body, 20000) ?? "";
  const head = cleanStr(input?.head, 200);
  const base = cleanStr(input?.base, 200);
  if (!head || !base) bad("A pull request needs a head branch and a base branch.");
  const p = host.provider;
  if (p === "github" || p === "forgejo") {
    const pr = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls`, { method: "POST", body: { title, body, head, base } });
    return normalizePr(p, pr, host.id);
  }
  if (p === "gitlab") {
    const mr = await apiFetch(host, `/projects/${enc(`${owner}/${name}`)}/merge_requests`, { method: "POST", body: { title, description: body, source_branch: head, target_branch: base } });
    return normalizePr(p, mr, host.id);
  }
  if (p === "bitbucket") {
    const pr = await apiFetch(host, `/repositories/${enc(owner)}/${enc(name)}/pullrequests`, { method: "POST", body: { title, description: body, source: { branch: { name: head } }, destination: { branch: { name: base } } } });
    return normalizePr(p, pr, host.id);
  }
  if (p === "azure") {
    const pr = await apiFetch(host, `/${enc(owner)}/_apis/git/repositories/${enc(name)}/pullrequests?api-version=7.1`, { method: "POST", body: { title, description: body, sourceRefName: `refs/heads/${head}`, targetRefName: `refs/heads/${base}` } });
    return normalizePr(p, pr, host.id);
  }
  bad(`${PROVIDER_LABELS[p] ?? p} has no pull-request creation LocalAide can call yet.`);
}

export async function scRepoCreate(hostId, input) {
  const host = getHost(hostId);
  const name = cleanStr(input?.name, 100);
  if (!name) bad("Give the new repository a name.");
  const description = cleanStr(input?.description, 500) ?? "";
  const isPrivate = input?.private === true;
  const p = host.provider;
  if (p === "github" || p === "forgejo") {
    const repo = await apiFetch(host, "/user/repos", { method: "POST", body: { name, description, private: isPrivate } });
    return normalizeRepo(p, repo);
  }
  if (p === "gitlab") {
    const repo = await apiFetch(host, "/projects", { method: "POST", body: { name, description, visibility: isPrivate ? "private" : "public" } });
    return normalizeRepo(p, repo);
  }
  if (p === "bitbucket") {
    const who = await apiFetch(host, "/user");
    const repo = await apiFetch(host, `/repositories/${enc(who?.username ?? "")}`, { method: "POST", body: { slug: name.toLowerCase().replace(/[^a-z0-9-]/g, "-"), name, description, is_private: isPrivate } });
    return normalizeRepo(p, repo);
  }
  bad(`${PROVIDER_LABELS[p] ?? p} has no repository creation LocalAide can call yet.`);
}

// ---- Review / merge / labels / reviewers (GitHub-first) ------------------

export async function scPrReview(hostId, repo, number, input) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Submitting a review is wired for GitHub first; other hosts say so in their note.");
  const { owner, repo: name } = repoRef(repo);
  const event = input?.event;
  if (!["APPROVE", "REQUEST_CHANGES", "COMMENT"].includes(event)) bad("A review approves, requests changes, or comments.");
  const body = cleanStr(input?.body, 20000) ?? "";
  const review = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls/${Number(number)}/reviews`, { method: "POST", body: { event, body } });
  return { id: String(review.id), state: review.state, body: review.body ?? "" };
}

export async function scPrComment(hostId, repo, number, input) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Inline comments are wired for GitHub first; other hosts say so in their note.");
  const { owner, repo: name } = repoRef(repo);
  const body = cleanStr(input?.body, 20000);
  const path = cleanStr(input?.path, 500);
  const line = Number(input?.line);
  if (!body || !path || !Number.isFinite(line) || line <= 0) bad("An inline comment needs text, a file path and a line number.");
  const detail = await scPrDetail(hostId, repo, number);
  const comment = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls/${Number(number)}/comments`, {
    method: "POST",
    body: { body, commit_id: detail.head.sha, path, line: Math.floor(line), side: "RIGHT" },
  });
  return { id: String(comment.id), path, line: Math.floor(line), url: comment.html_url ?? null };
}

export async function scPrMerge(hostId, repo, number, input) {
  const host = getHost(hostId);
  const { owner, repo: name } = repoRef(repo);
  const num = Number(number);
  const p = host.provider;
  const method = input?.method;
  if (p === "github" || p === "forgejo") {
    if (method && !["merge", "squash", "rebase"].includes(method)) bad("Merge with merge, squash or rebase.");
    const out = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls/${num}/merge`, { method: p === "github" ? "PUT" : "POST", body: p === "github" ? { merge_method: method ?? "merge" } : { Do: method ?? "merge" } });
    return { merged: out.merged === true || out.merged === undefined, message: out.message ?? "Merged." };
  }
  if (p === "gitlab") {
    const out = await apiFetch(host, `/projects/${enc(`${owner}/${name}`)}/merge_requests/${num}/merge`, { method: "PUT", body: {} });
    return { merged: out.state === "merged", message: out.state ?? "Merged." };
  }
  if (p === "bitbucket") {
    await apiFetch(host, `/repositories/${enc(owner)}/${enc(name)}/pullrequests/${num}/merge`, { method: "POST", body: {} });
    return { merged: true, message: "Merged." };
  }
  if (p === "azure") {
    const out = await apiFetch(host, `/${enc(owner)}/_apis/git/repositories/${enc(name)}/pullrequests/${num}?api-version=7.1`, { method: "PATCH", body: { status: "completed" } });
    return { merged: String(out.status ?? "").toLowerCase() === "completed", message: "Completed." };
  }
  bad(`${PROVIDER_LABELS[p] ?? p} has no merge LocalAide can call yet.`);
}

/** Update branch (GitHub) — the merge-queue / auto-merge actions need GraphQL and are not wired. */
export async function scPrAction(hostId, repo, number, action) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Branch updates are wired for GitHub first.");
  if (action !== "update-branch") bad("The wired actions are merge and update-branch; auto-merge needs GraphQL and is not wired yet.");
  const { owner, repo: name } = repoRef(repo);
  const out = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls/${Number(number)}/update-branch`, { method: "PUT", body: {} });
  return { ok: true, message: out.message ?? "Branch updated." };
}

export async function scPrLabels(hostId, repo, number) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Label candidates are wired for GitHub first.");
  const { owner, repo: name } = repoRef(repo);
  const rows = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/labels?per_page=100`);
  return (Array.isArray(rows) ? rows : []).map((l) => ({ name: l.name, color: l.color ?? null }));
}

export async function scPrSetLabels(hostId, repo, number, labels) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Setting labels is wired for GitHub first.");
  const { owner, repo: name } = repoRef(repo);
  const clean = (Array.isArray(labels) ? labels : []).map((l) => cleanStr(l, 100)).filter(Boolean).slice(0, 20);
  const rows = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/issues/${Number(number)}/labels`, { method: "PUT", body: { labels: clean } });
  return (Array.isArray(rows) ? rows : []).map((l) => l.name);
}

export async function scPrReviewers(hostId, repo, number) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Reviewer candidates are wired for GitHub first.");
  const { owner, repo: name } = repoRef(repo);
  const rows = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/collaborators?affiliation=all&per_page=100`);
  return (Array.isArray(rows) ? rows : []).map((u) => ({ login: u.login, avatar: u.avatar_url ?? null }));
}

export async function scPrSetReviewers(hostId, repo, number, reviewers) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Requesting reviewers is wired for GitHub first.");
  const { owner, repo: name } = repoRef(repo);
  const clean = (Array.isArray(reviewers) ? reviewers : []).map((r) => cleanStr(r, 120)).filter(Boolean).slice(0, 10);
  if (clean.length === 0) bad("Pick at least one reviewer.");
  const out = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls/${Number(number)}/requested_reviewers`, { method: "POST", body: { reviewers: clean } });
  return (out.requested_reviewers ?? []).map((r) => r.login);
}

// ---- Stacked PRs (GitHub) -------------------------------------------------

export async function scStack(hostId, repo, number) {
  const host = getHost(hostId);
  if (host.provider !== "github") bad("Stacked pull requests are wired for GitHub first; other hosts say so in their note.");
  const { owner, repo: name } = repoRef(repo);
  const start = await scPrDetail(hostId, repo, number);
  const rows = await apiFetch(host, `/repos/${enc(owner)}/${enc(name)}/pulls?state=open&per_page=100`);
  const open = (Array.isArray(rows) ? rows : []).map((r) => normalizePr("github", r, host.id));
  const up = [start];
  let guard = 0;
  while (guard < 10) {
    guard += 1;
    const top = up[0];
    const parent = open.find((pr) => pr.head.ref === top.base.ref && pr.number !== top.number);
    if (!parent) break;
    up.unshift(parent);
  }
  const down = [];
  guard = 0;
  let current = start;
  while (guard < 10) {
    guard += 1;
    const child = open.find((pr) => pr.base.ref === current.head.ref && pr.number !== current.number);
    if (!child) break;
    down.push(child);
    current = child;
  }
  return { stack: [...up, ...down], note: up.length + down.length <= 1 ? "This pull request stands alone — no other open PR shares its base or head branch." : null };
}

// ---- Local git ------------------------------------------------------------

function runGit(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile("git", args, { cwd, timeout: 30_000, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || error.message || "").trim().split("\n").pop() ?? "git failed";
        reject(AppError.invalidInput(`git ${args[0]}: ${message.slice(0, 200)}`));
        return;
      }
      resolve(String(stdout ?? ""));
    });
  });
}

function validDir(pathValue) {
  const dir = cleanStr(pathValue, 1000);
  if (!dir) bad("Pick a folder first.");
  try {
    if (!fs.statSync(dir).isDirectory()) bad("That folder does not exist.");
  } catch (e) {
    if (e instanceof AppError) throw e;
    bad("That folder does not exist.");
  }
  return dir;
}

/** Repo discovery from git remotes: folder → remotes, branch, identity. */
export async function scDiscover(folder) {
  const dir = validDir(folder);
  const top = (await runGit(dir, ["rev-parse", "--show-toplevel"])).trim();
  const [remotesOut, branch] = await Promise.all([
    runGit(dir, ["remote", "-v"]).catch(() => ""),
    runGit(dir, ["branch", "--show-current"]).catch(() => ""),
  ]);
  const remotes = parseRemotes(remotesOut);
  const origin = remotes.find((r) => r.name === "origin") ?? remotes[0] ?? null;
  return {
    folder: top || dir,
    branch: branch.trim() || null,
    remotes,
    identity: origin?.identity ?? null,
    provider_guess: origin?.identity ? providerForHost(origin.identity.host) : null,
  };
}

/** Checkout a PR's branch locally: fetch the remote, then check it out. */
export async function scPrCheckout(hostId, repo, number, folder) {
  const host = getHost(hostId);
  const dir = validDir(folder);
  await runGit(dir, ["rev-parse", "--show-toplevel"]);
  const detail = await scPrDetail(hostId, repo, number);
  const remote = (await runGit(dir, ["remote"]).catch(() => "")).split("\n").map((s) => s.trim()).filter(Boolean);
  const remoteName = remote.includes("origin") ? "origin" : remote[0];
  if (!remoteName) bad("This folder has no git remote to fetch the pull request from.");
  const headRef = detail.head.ref;
  if (!headRef) bad("That pull request has no head branch to check out.");
  if (host.provider === "github") {
    await runGit(dir, ["fetch", remoteName, `pull/${detail.number}/head:${headRef}`]);
  } else {
    await runGit(dir, ["fetch", remoteName, headRef]);
  }
  await runGit(dir, ["checkout", headRef]);
  return { branch: headRef, folder: dir, number: detail.number, title: detail.title };
}

/** Rebase a stack of local branches onto their bases, bottom-up. */
export async function scStackRebase(folder, branches) {
  const dir = validDir(folder);
  await runGit(dir, ["rev-parse", "--show-toplevel"]);
  const list = (Array.isArray(branches) ? branches : [])
    .map((b) => ({ branch: cleanStr(b?.branch, 200), base: cleanStr(b?.base, 200) }))
    .filter((b) => b.branch && b.base);
  if (list.length === 0) bad("Give the stack branches and their bases first.");
  await runGit(dir, ["fetch", "--all", "--prune"]);
  const results = [];
  for (const { branch, base } of list) {
    try {
      await runGit(dir, ["checkout", branch]);
      await runGit(dir, ["rebase", base]);
      results.push({ branch, base, ok: true, message: "Rebased." });
    } catch (e) {
      results.push({ branch, base, ok: false, message: e?.message ?? "Rebase failed." });
      break;
    }
  }
  return results;
}
