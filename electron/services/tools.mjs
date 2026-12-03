// Running a tool. Every path is resolved inside the workspace (or the
// chat's own folder), every command is checked before it runs, and anything
// that changes something asks first unless the mode allows it.

import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { workspaceDir } from "../core/paths.mjs";
import { AppError } from "../core/errors.mjs";
import { run } from "../core/db.mjs";
import { TOOLS } from "./toolSpecs.mjs";
import { searchWeb, readPage } from "./websearch.mjs";
import { searchLibrary, searchIndex } from "./library.mjs";
import { loadConfig } from "../core/config.mjs";
import { createNote, listNotes } from "./memory.mjs";

const MAX_READ_BYTES = 512 * 1024;
const MAX_OUTPUT = 60_000;

/**
 * Commands that only read: in "smart" approval mode they run without
 * asking. Interpreters and build tools (node, python, npm, cargo…) are not
 * here — they can run any code — and neither is anything that chains,
 * pipes, substitutes or redirects.
 */
const READ_ONLY = new Set([
  "ls", "dir", "cat", "type", "head", "tail", "wc", "pwd", "echo", "grep", "rg",
  "find", "git", "which", "where", "whoami", "date", "stat", "file", "du", "df",
  "tree", "jq", "uname", "hostname", "env", "printenv",
]);

/** git verbs that only look. */
const GIT_READ_VERBS = new Set(["status", "log", "diff", "show", "rev-parse", "ls-files", "blame", "branch", "remote", "describe", "shortlog", "grep", "tag"]);

/** The first word of a command, lowercased, without a path. */
export const commandName = (command) =>
  path.basename(String(command ?? "").trim().split(/\s+/)[0] ?? "").toLowerCase();

/** True when a command cannot change anything on disk. */
export function looksReadOnly(command) {
  const text = String(command ?? "").trim();
  if (!text) return false;
  const name = commandName(text);
  if (!READ_ONLY.has(name)) return false;
  // Chaining, pipes, substitution, redirection or a second line can hide
  // any other command behind a harmless first word.
  if (/[;&|`<>\n\r]|\$\(/.test(text)) return false;
  const words = text.split(/\s+/);
  if (name === "find" && words.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(w))) return false;
  if (name === "git") {
    let i = 1;
    // Global options before the verb: -C <dir>, -c <k=v>, --no-pager…
    while (i < words.length && words[i].startsWith("-")) {
      if (words[i] === "-C" || words[i] === "-c") i += 2;
      else i += 1;
    }
    const verb = words[i] ?? "";
    if (!GIT_READ_VERBS.has(verb)) return false;
    const rest = words.slice(i + 1);
    const flags = verb === "tag" ? "dafsmuF" : verb === "branch" ? "dDmMcCfu" : "";
    const destructive = (w) =>
      (flags && new RegExp(`^-[${flags}]$`).test(w)) ||
      /^(--delete|--move|--copy|--force|--set-upstream-to.*|--unset-upstream|--edit-description|--annotate|--sign|--output.*|-o)$/.test(w);
    if (rest.some(destructive)) return false;
    const listing = /^(-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|--show-current|--contains|--merged|--no-merged|--points-at|--sort=.*|--format=.*)$/;
    if ((verb === "branch" || verb === "tag") && rest.length > 0 && !listing.test(rest[0])) return false;
    if (verb === "remote" && rest.length > 0 && !/^(-v|--verbose|show|get-url)$/.test(rest[0])) return false;
  }
  // `env NAME=value command` runs the command.
  if (name === "env" && words.length > 1) return false;
  return true;
}

const truncate = (text, max = MAX_OUTPUT) =>
  text.length > max ? text.slice(0, max) + `\n… (${text.length - max} more characters)` : text;

/** Resolves a chat file path inside the jail (workspace or project folder). */
function jailPath(cwdRoot, candidate) {
  const root = cwdRoot && String(cwdRoot).trim() ? String(cwdRoot).trim() : workspaceDir();
  const full = path.resolve(root, String(candidate ?? ""));
  if (full !== path.resolve(root) && !full.startsWith(path.resolve(root) + path.sep)) {
    throw new Error("That path is outside the chat's folder.");
  }
  return full;
}

/** One row in the audit, so the Settings screen can show what ran. */
function audit(name, action, file, approved, status, details) {
  try {
    run(
      `INSERT INTO tool_audits (timestamp, tool_name, action, path, approved, status, details)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      Date.now(), name, action ?? "", file ?? null, approved ? 1 : 0, status ?? "ok", details ?? null,
    );
  } catch {
    /* the audit must never break the tool */
  }
}

/**
 * The recall tool's search: indexed documents (by meaning and words when
 * the meaning model runs, by words otherwise) plus the user's memory
 * notes, each file once.
 */
async function recallSearch(query, limit) {
  let meaning = false;
  let docs = [];
  try {
    const { embeddingRunning } = await import("./embedding.mjs");
    meaning = embeddingRunning();
  } catch {
    meaning = false;
  }
  try {
    docs = meaning ? await searchIndex({ query, mode: "hybrid", limit }) : searchLibrary(query, limit);
  } catch {
    docs = searchLibrary(query, limit);
    meaning = false;
  }
  // Notes matched by their words: the more query words a note has, the better.
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  let notes = [];
  try {
    notes = listNotes()
      .map((n) => {
        const hay = `${n.title}\n${n.content ?? ""}`.toLowerCase();
        const score = words.filter((w) => hay.includes(w)).length;
        return { n, score };
      })
      .filter((x) => x.score > 0 && x.score >= Math.ceil(words.length / 2))
      .sort((a, b) => b.score - a.score)
      .slice(0, 3)
      .map(({ n, score }) => {
        const body = String(n.content ?? "");
        const at = Math.max(0, body.toLowerCase().indexOf(words.find((w) => body.toLowerCase().includes(w)) ?? ""));
        return { path: n.path, title: n.title || "Note", snippet: body.slice(Math.max(0, at - 60), at + 200).replace(/\s+/g, " ").trim(), score };
      });
  } catch {
    notes = [];
  }
  const seen = new Set();
  const merged = [];
  for (const hit of [...docs, ...notes]) {
    if (seen.has(hit.path)) continue;
    seen.add(hit.path);
    merged.push(hit);
  }
  return { docs: merged.slice(0, limit + 2), meaning };
}

/** The provider the chat's web tools use: the one picked in Settings. */
function chatSearchProvider() {
  const wanted = loadConfig().web_search?.provider;
  return typeof wanted === "string" && wanted ? wanted : "auto";
}

/** A thrown error as one line the model (and the tool card) can read. */
function errorText(e) {
  const message = String(e?.message ?? e ?? "The tool failed.");
  if (e?.code === "INTERNAL" && e?.detail) return `${message} (${String(e.detail).split("\n")[0].slice(0, 200)})`;
  return message;
}

/**
 * One tool call. Returns { ok, summary, output, citations? }.
 * `citationStart` numbers this call's sources after the ones the answer
 * already has, so [n] stays unique across several searches.
 */
export async function runTool(name, args, { approved = false, signal, cwdRoot, citationStart = 1, claimCitations = null } = {}) {
  const spec = TOOLS[name];
  if (!spec) return { ok: false, summary: `No tool called ${name}.`, output: "" };
  if (spec.risky && !approved) {
    return { ok: false, summary: "Waiting for your approval.", output: "" };
  }
  if (signal?.aborted) return { ok: false, summary: "Stopped.", output: "" };
  args = args && typeof args === "object" ? args : {};
  // Numbers are claimed once the result is known, so look-ups running side
  // by side never share an [n].
  const claim = (count) =>
    typeof claimCitations === "function" ? claimCitations(count) : Math.max(1, Math.trunc(Number(citationStart)) || 1);

  try {
    switch (name) {
      case "web_search": {
        const query = String(args.query ?? "").trim();
        if (!query) return { ok: false, summary: "No search words.", output: "Give the search a few words in `query`." };
        const limit = Math.max(1, Math.min(8, Math.trunc(Number(args.max_results)) || 5));
        const hits = await searchWeb(chatSearchProvider(), query, limit, undefined, { signal, fallback: true });
        const first = claim(hits.length);
        const lines = hits.map((hit, i) => `[${first + i}] ${hit.title}\n${hit.url}${hit.snippet ? `\n${hit.snippet}` : ""}`);
        audit(name, "web_search", null, approved, "ok", `${hits.length} results`);
        return {
          ok: true,
          summary: `${hits.length} ${hits.length === 1 ? "result" : "results"}`,
          output: lines.join("\n\n") || `No results for "${query}". Try other words.`,
          citations: hits.map((hit, i) => ({
            index: first + i,
            source: hit.url,
            title: hit.title,
            snippet: hit.snippet.slice(0, 300),
            score: 0,
          })),
        };
      }
      case "read_url": {
        const url = String(args.url ?? "").trim();
        if (!url) return { ok: false, summary: "No address.", output: "Give the full http or https address in `url`." };
        const page = await readPage(url, "auto", undefined, { signal });
        audit(name, "read_url", page.url, approved, "ok", page.title ?? "");
        const first = claim(1);
        const header = `[${first}] ${page.title || page.url}\n${page.url}\n\n`;
        return {
          ok: true,
          summary: page.title || "Page read",
          output: truncate(header + page.content),
          citations: [
            {
              index: first,
              source: page.url,
              title: page.title || page.url,
              snippet: page.content.slice(0, 300),
              score: 0,
            },
          ],
        };
      }
      case "recall": {
        const query = String(args.query ?? "").trim();
        if (!query) return { ok: false, summary: "No search words.", output: "Give the search a few words in `query`." };
        const { docs, meaning } = await recallSearch(query, 6);
        const first = claim(docs.length);
        const note = meaning ? "" : "(These matched the words only: no meaning model is running, so a differently worded match may be missed.)\n\n";
        const text = docs.map((d, i) => `[${first + i}] ${d.title} (${d.path})\n${d.snippet}`).join("\n\n");
        audit(name, "recall", null, approved, "ok", `${docs.length} matches`);
        return {
          ok: true,
          summary: `${docs.length} ${docs.length === 1 ? "match" : "matches"}`,
          output: text ? note + text : `Nothing saved matches "${query}".${meaning ? "" : " The search matched words only; try other words."}`,
          citations: docs.map((d, i) => ({
            index: first + i,
            source: d.path,
            title: d.title,
            snippet: String(d.snippet ?? "").slice(0, 300),
            score: d.score ?? 0,
          })),
        };
      }
      case "save_note": {
        const note = createNote(String(args.title ?? ""), String(args.content ?? ""), null);
        audit(name, "save_note", note.path, approved, "ok", note.title);
        return { ok: true, summary: `Saved note ${note.title}`, output: `Saved to ${note.path}.` };
      }
      case "read_file": {
        const file = jailPath(cwdRoot, args.path);
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        if (!stat || !stat.isFile()) return { ok: false, summary: "No such file.", output: "" };
        if (stat.size > MAX_READ_BYTES) {
          return { ok: false, summary: "File too large.", output: "That file is too big to read in one go." };
        }
        audit(name, "read_file", file, approved, "ok", null);
        return { ok: true, summary: path.basename(file), output: truncate(fs.readFileSync(file, "utf8")) };
      }
      case "write_file": {
        const file = jailPath(cwdRoot, args.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, String(args.content ?? ""), "utf8");
        audit(name, "write_file", file, approved, "ok", null);
        return { ok: true, summary: `Wrote ${path.basename(file)}`, output: `Saved ${args.path}.` };
      }
      case "list_files": {
        const dir = args.path ? jailPath(cwdRoot, args.path) : cwdRoot ? jailPath(cwdRoot, ".") : workspaceDir();
        if (!fs.existsSync(dir)) return { ok: false, summary: "No such folder.", output: "" };
        const entries = fs.readdirSync(dir, { withFileTypes: true }).slice(0, 400);
        const lines = entries.map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
        audit(name, "list_dir", dir, approved, "ok", `${lines.length} entries`);
        return { ok: true, summary: `${lines.length} entries`, output: lines.join("\n") || "The folder is empty." };
      }
      case "run_command": {
        const command = String(args.command ?? "").trim();
        if (!command) return { ok: false, summary: "No command.", output: "Give the command line in `command`." };
        const root = cwdRoot ? jailPath(cwdRoot, ".") : workspaceDir();
        const cwd = args.cwd ? jailPath(cwdRoot, args.cwd) : root;
        const started = Date.now();
        const result = await runCommand(command, {
          cwd,
          timeoutSeconds: Math.min(300, Math.max(1, Number(args.timeout_seconds) || 60)),
          signal,
        });
        audit(
          name, "run_command", command.slice(0, 200), approved,
          result.code === 0 ? "ok" : "failed", `exit ${result.code}`,
        );
        // The first line is the terminal card's metadata (exit code, time,
        // whether the output was cut); the command's own output follows.
        const text = truncate(result.output);
        const meta = {
          exit: result.timedOut ? null : result.code,
          ms: Date.now() - started,
          timed_out: result.timedOut === true,
          cut: text.length < result.output.length,
          saved: null,
          cwd: path.relative(root, cwd).split(path.sep).join("/"),
        };
        return {
          ok: result.code === 0,
          summary: result.timedOut ? "Stopped at the time limit" : result.code === 0 ? "Command finished" : `Exited with ${result.code}`,
          output: `${JSON.stringify(meta)}\n${text}`,
        };
      }
      default:
        // ask_user, todo_write, subagent and learn_skill are handled by the
        // chat loop, which needs to talk to the UI instead of the disk.
        return { ok: false, summary: `${name} is handled by the chat.`, output: "" };
    }
  } catch (e) {
    if (signal?.aborted || e?.name === "AbortError") return { ok: false, summary: "Stopped.", output: "" };
    const text = errorText(e);
    audit(name, name, null, approved, "failed", text.slice(0, 200));
    return { ok: false, summary: text.slice(0, 200), output: text };
  }
}

/** Runs one command, with a hard timeout that kills the whole tree. */
function runCommand(command, { cwd, timeoutSeconds, signal }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ code: 1, output: "(stopped before it started)" });
      return;
    }
    const isWin = process.platform === "win32";
    const child = spawn(isWin ? "cmd.exe" : "/bin/sh", isWin ? ["/d", "/s", "/c", command] : ["-c", command], {
      cwd,
      env: { ...process.env, NO_COLOR: "1", CLICOLOR: "0" },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      // Its own process group on POSIX, so a timeout or Stop ends every
      // process the command started, not only the shell.
      detached: !isWin,
    });
    let output = "";
    const collect = (chunk) => {
      if (output.length < MAX_OUTPUT * 2) output += chunk.toString();
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);

    const kill = () => {
      if (isWin) {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true });
        return;
      }
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        try {
          child.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
    };
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      output += `\n(stopped after ${timeoutSeconds} s)`;
      kill();
    }, timeoutSeconds * 1000);
    signal?.addEventListener("abort", kill, { once: true });

    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", kill);
      resolve({ code: code ?? 1, output: output.trim(), timedOut });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: 1, output: String(e) });
    });
  });
}
