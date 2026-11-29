// Slice 8: source control, decision inbox, PRs.
// The pure, testable half: remote-URL parsing, per-host API facts, Slack
// binding + decision-item validators, quiet-hours math. Each function takes
// untrusted input and either returns a clean value or throws
// AppError.invalidInput; the IPC table merges results into config.json or
// the decision_items table, so a bad write can never corrupt stored state.
//
// Honest limits, on purpose:
// - GitCafe and Cursor-origin have no public API LocalAide can call with a
//   token, so they report "not yet" instead of pretending to connect.
// - GitHub is the only host with the full surface (repos, PRs, review,
//   merge, labels, reviewers, checks, stacks). GitLab, Bitbucket, Forgejo
//   and Azure DevOps get repos + PR list/detail/create/merge where their
//   public API allows; anything else says so per host.
// - A token is never logged and never appears in an error message.

import { AppError } from "../core/errors.mjs";

const bad = (message) => {
  throw AppError.invalidInput(message);
};

const isObj = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const cleanStr = (value, max) => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
};
const boolOf = (value, fallback) => (typeof value === "boolean" ? value : fallback);
const newId = (prefix) =>
  `${prefix}_${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff).toString(16).padStart(4, "0")}`;

/** The seven host packages GOAT ships, over one shared core. */
export const SOURCE_CONTROL_PROVIDERS = ["github", "gitlab", "bitbucket", "azure", "forgejo", "gitcafe", "cursor-origin"];

export const PROVIDER_LABELS = {
  github: "GitHub",
  gitlab: "GitLab",
  bitbucket: "Bitbucket",
  azure: "Azure DevOps",
  forgejo: "Forgejo",
  gitcafe: "GitCafe",
  "cursor-origin": "Cursor",
};

/**
 * What each host can actually do from this app. `api` is null when the
 * host has no public API a token can call — those hosts stay "not yet".
 * `ops` lists the PR operations the client in sourceControl.mjs implements.
 */
export const HOST_CAPABILITIES = {
  github: { ops: ["repos", "prs", "pr_detail", "pr_create", "repo_create", "pr_checkout", "review", "comment", "merge", "labels", "reviewers", "checks", "stack"], note: null },
  gitlab: { ops: ["repos", "prs", "pr_detail", "pr_create", "repo_create", "pr_checkout", "merge", "checks"], note: "Reviews, labels and reviewers are not wired for GitLab yet — its API needs a different shape per call." },
  bitbucket: { ops: ["repos", "prs", "pr_detail", "pr_create", "repo_create", "pr_checkout", "merge"], note: "Reviews, labels and reviewers are not wired for Bitbucket yet." },
  azure: { ops: ["repos", "prs", "pr_detail", "pr_create", "pr_checkout", "merge"], note: "Needs the organisation in the host address (https://dev.azure.com/your-org). Repo creation is not wired for Azure DevOps yet." },
  forgejo: { ops: ["repos", "prs", "pr_detail", "pr_create", "repo_create", "pr_checkout", "merge", "checks"], note: "Reviews, labels and reviewers are not wired for Forgejo yet." },
  gitcafe: { ops: ["pr_checkout"], note: "GitCafe has no public API LocalAide can call with a token, so only local checkout works for now." },
  "cursor-origin": { ops: ["pr_checkout"], note: "Cursor has no public source-control API LocalAide can call, so only local checkout works for now." },
};

/** The API root for a host, or null when the host has no callable API. */
export function hostApiBase(host) {
  const provider = host?.provider;
  const base = typeof host?.base_url === "string" && host.base_url.trim()
    ? host.base_url.trim().replace(/\/+$/, "")
    : null;
  switch (provider) {
    case "github": return base ?? "https://api.github.com";
    case "gitlab": return `${base ?? "https://gitlab.com"}/api/v4`;
    case "bitbucket": return "https://api.bitbucket.org/2.0";
    case "azure": return base ?? null;
    case "forgejo": return base ? `${base}/api/v1` : null;
    default: return null;
  }
}

/** Whether a host can even be tested (needs an API root and a token, except GitHub public reads). */
export function hostSupport(host) {
  const caps = HOST_CAPABILITIES[host?.provider] ?? null;
  if (!caps) return { supported: false, reason: "Unknown host." };
  const api = hostApiBase(host);
  if (!api) return { supported: false, reason: caps.note ?? "This host has no API LocalAide can call yet." };
  return { supported: true, reason: null, ops: caps.ops, note: caps.note };
}

// ---- Remote URLs ---------------------------------------------------------
// git@github.com:omarjson/LocalAide.git and
// https://github.com/omarjson/LocalAide(.git) both become
// { host: "github.com", owner: "omarjson", repo: "LocalAide" }.

const SSH_REMOTE = /^[\w.-]+@([\w.-]+):([^/\s]+)\/([^/\s]+?)(?:\.git)?$/;
const HTTPS_REMOTE = /^https?:\/\/([\w.-]+)\/([^/\s]+)\/([^/\s]+?)(?:\.git)?(?:\/.*)?$/;

/** A git remote URL → { host, owner, repo }, or null when unparseable. */
export function parseRemoteUrl(url) {
  if (typeof url !== "string") return null;
  const trimmed = url.trim();
  const match = SSH_REMOTE.exec(trimmed) ?? HTTPS_REMOTE.exec(trimmed);
  if (!match) return null;
  const [, host, owner, repo] = match;
  if (!host || !owner || !repo) return null;
  return { host: host.toLowerCase(), owner, repo };
}

/** Guess the provider from a remote's hostname. */
export function providerForHost(hostname) {
  const host = String(hostname ?? "").toLowerCase();
  if (host === "github.com" || host.endsWith(".github.com")) return "github";
  if (host === "gitlab.com" || host.endsWith(".gitlab.com")) return "gitlab";
  if (host === "bitbucket.org") return "bitbucket";
  if (host === "dev.azure.com" || host.endsWith(".visualstudio.com")) return "azure";
  if (host === "git.cafe") return "gitcafe";
  return null;
}

/** Parse `git remote -v` output into [{ name, url, identity }]. */
export function parseRemotes(text) {
  const seen = new Map();
  for (const line of String(text ?? "").split("\n")) {
    const match = /^(\S+)\s+(\S+)\s+\(fetch\)$/.exec(line.trim());
    if (!match) continue;
    const [, name, url] = match;
    if (seen.has(name)) continue;
    const identity = parseRemoteUrl(url);
    seen.set(name, { name, url, identity });
  }
  return [...seen.values()];
}

// ---- Slack bindings ------------------------------------------------------
// GOAT: SlackChannelSettings + botBindings per channel (slackBindings.ts).
// A binding names a Slack channel and a bot; live delivery needs a Slack
// app + bot token, which LocalAide does not have — the binding is stored,
// the delivery stays an honest placeholder (see sourceControl note in
// progress; `live` is always false until a token is saved).

const CHANNEL_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function validateSlackBinding(input) {
  if (!isObj(input)) bad("A Slack binding needs a channel and a bot.");
  const channelId = cleanStr(input.channel_id, 64);
  if (!channelId || !CHANNEL_ID.test(channelId)) bad("The Slack channel id looks like C0123456789 (letters, digits, _ and -).");
  const channelName = cleanStr(input.channel_name, 80);
  const botId = cleanStr(input.bot_id, 80);
  if (!botId) bad("Pick the bot this channel talks to.");
  return {
    id: typeof input.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(input.id)
      ? input.id
      : newId("slack"),
    channel_id: channelId,
    channel_name: channelName,
    bot_id: botId,
    enabled: boolOf(input.enabled, true),
    /** Live Slack delivery is off until a Slack app + bot token exists. */
    live: false,
  };
}

export function normalizeSlackBindings(input, current = []) {
  const list = Array.isArray(input) ? input : current;
  if (list.length > 50) bad("Keep at most 50 Slack bindings.");
  return list.map((b) => validateSlackBinding(b));
}

// ---- Decision inbox ------------------------------------------------------

export const DECISION_KINDS = ["approval", "user_input", "decision", "handoff"];
export const DECISION_STATUSES = ["pending", "answered"];

/** One stored inbox item (approvals live in chat.mjs, not here). */
export function validateDecisionItem(input) {
  if (!isObj(input)) bad("A decision needs a kind and a title.");
  const kind = input.kind;
  if (!DECISION_KINDS.includes(kind) || kind === "approval") {
    bad("A stored decision is a question, a durable decision or a handoff — live tool approvals are not stored.");
  }
  const title = cleanStr(input.title, 200);
  if (!title) bad("Give the decision a title (up to 200 characters).");
  const detail = cleanStr(input.detail, 2000) ?? "";
  const options = Array.isArray(input.options)
    ? input.options.map((o) => cleanStr(o, 120)).filter(Boolean).slice(0, 6)
    : [];
  const deadline = input.deadline_at === undefined || input.deadline_at === null
    ? null
    : Number(input.deadline_at);
  if (deadline !== null && (!Number.isFinite(deadline) || deadline <= 0)) bad("The deadline must be a Unix time in seconds.");
  const routedTo = input.routed_to ?? null;
  if (routedTo !== null && routedTo !== "parent" && routedTo !== "person") {
    bad("A handoff routes to its parent thread or to the person.");
  }
  return {
    id: typeof input.id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(input.id)
      ? input.id
      : newId("dec"),
    kind,
    title,
    detail,
    options,
    thread_id: cleanStr(input.thread_id, 64),
    parent_thread_id: cleanStr(input.parent_thread_id, 64),
    source: cleanStr(input.source, 120),
    routed_to: routedTo,
    status: "pending",
    answer: null,
    deadline_at: deadline,
    created_at: Number.isFinite(Number(input.created_at)) ? Math.floor(Number(input.created_at)) : Math.floor(Date.now() / 1000),
    answered_at: null,
  };
}

/** True when the inbox prefs say notifications are held right now. */
export function isQuietNow(prefs, now = new Date()) {
  if (!prefs?.quiet_hours) return false;
  const toMinutes = (value) => {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value ?? ""));
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
  };
  const start = toMinutes(prefs.quiet_start);
  const end = toMinutes(prefs.quiet_end);
  if (start === null || end === null) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  if (start <= end) return at >= start && at < end;
  return at >= start || at < end;
}
