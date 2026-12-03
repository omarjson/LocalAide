// The chat loop: send, stream, run tools, ask for approval, repeat.
// Emits exactly the ChatStreamEvent shapes the Svelte UI already renders.

import crypto from "node:crypto";
import { channel } from "../core/channels.mjs";
import { loadConfig, onlineAllowed } from "../core/config.mjs";
import { AppError } from "../core/errors.mjs";
import { log } from "../core/log.mjs";
import { runTool, looksReadOnly } from "./tools.mjs";
import { schemasFor, subagentTools, toolsFor, TOOLS } from "./toolSpecs.mjs";
import { buildBody, complete, effortOf, readStream, thinkingAllowance, ToolCallAccumulator } from "./stream.mjs";
import { engineStatus, localEndpoint } from "./engine.mjs";
import { recordUsage } from "./usage.mjs";
import { appendMessage, ensureThread, readThread } from "./threads.mjs";
import { memoryContextDetail } from "./memory.mjs";
import { subagentStart, subagentStep, subagentFinish } from "./subagents.mjs";
import { createDecisionItem } from "./decisionInbox.mjs";
import { modeOf, composeSystemPrompt, composeCompactSystemPrompt, toolGuidance } from "./modes.mjs";
import { learnSkill } from "./skills.mjs";
import { specsForChat, runChatTool } from "./mcp.mjs";

/** Running jobs, so a cancel or a steer can reach them. */
const jobs = new Map();

export const cancelJob = (jobId) => {
  const job = jobs.get(jobId);
  if (!job) return false;
  job.controller.abort();
  return true;
};

export const steerJob = (jobId, text) => {
  const job = jobs.get(jobId);
  if (!job || job.done) return false;
  job.steers.push(String(text ?? ""));
  return true;
};

/** Approval decisions the UI sent back, keyed by approval id. */
const approvals = new Map();

/**
 * What each live approval is asking, for the decision inbox (slice 8).
 * The inbox merges these with the stored decision_items at read time, so
 * an approval answered there resolves the same waiting turn.
 */
const pendingApprovals = new Map();

export function listPendingApprovals() {
  return [...pendingApprovals.values()].sort((a, b) => a.created_at - b.created_at);
}

export function decideTool(approvalId, decision) {
  const pending = approvals.get(approvalId);
  if (!pending) return false;
  approvals.delete(approvalId);
  pendingApprovals.delete(approvalId);
  pending.resolve(String(decision ?? "deny"));
  return true;
}

/**
 * Asks the UI and waits for the answer. `timer` seconds (0 = wait) is the
 * approval_timers countdown: a terminal command runs, or a plan accepts,
 * after that long unless the user declines first. Nothing waits forever.
 */
function askApproval(emit, { id, title, detail, preview, timer = 0, threadId = null, signal = null }) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve("stopped");
      return;
    }
    const approvalId = crypto.randomUUID();
    approvals.set(approvalId, { resolve: (decision) => finish(decision) });
    pendingApprovals.set(approvalId, {
      approval_id: approvalId,
      id,
      title,
      detail,
      preview: String(preview ?? "").slice(0, 600),
      thread_id: threadId,
      created_at: Math.floor(Date.now() / 1000),
    });
    emit({
      type: "tool_approval",
      payload: { approval_id: approvalId, id, title, detail, preview },
    });
    let settled = false;
    // Stop during a wait answers it: a countdown must never run a command
    // after the user stopped the answer.
    const onAbort = () => finish("stopped");
    const timerId =
      timer > 0
        ? setTimeout(() => finish("approve"), Math.min(600, Math.round(timer)) * 1000)
        : setTimeout(() => finish("timeout"), 5 * 60_000);
    function finish(decision) {
      if (settled) return;
      settled = true;
      clearTimeout(timerId);
      signal?.removeEventListener("abort", onAbort);
      approvals.delete(approvalId);
      pendingApprovals.delete(approvalId);
      resolve(signal?.aborted ? "stopped" : decision);
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Which provider a chat request goes to. */
export function resolveTarget(req = {}) {
  const cfg = loadConfig();
  const target = req.target ?? null;
  const providerId = target?.provider_id ?? (req.target === undefined && cfg.cloud_llm_enabled && onlineAllowed(cfg) ? cfg.active_cloud_provider : null);
  if (providerId) {
    if (!onlineAllowed(cfg)) {
      throw new AppError("CLOUD_OFF", "Online providers are switched off. Turn them on in Settings → Online providers.");
    }
    const provider = cfg.cloud_providers.find((p) => p.id === providerId);
    if (!provider) throw AppError.notFound("That provider is no longer saved.");
    if (!provider.enabled) throw new AppError("PROVIDER_OFF", `${provider.label} is switched off.`);
    const base = provider.base_url.replace(/\/+$/, "");
    const model =
      target?.model ||
      (cfg.active_cloud_provider === provider.id ? cfg.active_cloud_model : null) ||
      provider.model ||
      "";
    return {
      url: `${base}/chat/completions`,
      bearer: provider.api_key || null,
      label: provider.label,
      model,
      local: false,
      providerId: provider.id,
    };
  }
  const local = localEndpoint();
  if (!local) {
    throw new AppError("NO_MODEL", "No model is loaded. Pick one in the model menu, or add an online provider.");
  }
  return { url: local.url, bearer: local.bearer, label: "This computer", model: "", local: true, providerId: null };
}

/** Turns the saved history into wire messages. */
function historyToWire(history = [], systemPrompt) {
  const messages = [];
  if (systemPrompt?.trim()) messages.push({ role: "system", content: systemPrompt.trim() });
  for (const msg of history) {
    if (msg.steer) continue; // a steer is never sent back
    if (msg.error) continue;
    const role = msg.role === "assistant" ? "assistant" : "user";
    const content = String(msg.content ?? "");
    if (!content.trim() && !msg.images?.length) continue;
    if (role === "user" && msg.images?.length) {
      messages.push({
        role,
        content: [
          ...(content.trim() ? [{ type: "text", text: content }] : []),
          ...msg.images.map((url) => ({ type: "image_url", image_url: { url } })),
        ],
      });
    } else {
      messages.push({ role, content });
    }
  }
  return messages;
}

/** Whether an approval mode asks before this call, from the UI's modes. */
function needsApprovalFor(spec, call, args, mode, allowedTools, timers) {
  if (allowedTools.includes(call.name)) return false; // "Allow for this chat"
  // Only tools that change something can ask; MCP servers set risky from
  // their auto_approve switch.
  if (!spec.risky) return false;
  if (mode === "auto") return false;
  // smart asks only when there is risk: read-only shell work runs by itself.
  if (mode === "smart" && call.name === "run_command" && looksReadOnly(args.command)) return false;
  // plan_auto_accept: a plan shown for approval accepts after N seconds;
  // terminal commands run after the terminal countdown, unless 0 = wait.
  const timer =
    mode === "plan"
      ? timers.plan_auto_accept_secs
      : call.name === "run_command"
        ? timers.terminal_approval_secs
        : 0;
  return { ask: true, timer };
}

/**
 * Runs one chat turn. Returns the job id immediately; every event streams
 * through the channel.
 */
export function startChat(req, channelId) {
  const jobId = crypto.randomUUID();
  const emit = (event) => channel(channelId).send(event);
  const controller = new AbortController();
  const job = { controller, steers: [], done: false, id: jobId };
  jobs.set(jobId, job);

  // Runs in the background: the IPC call returns the job id at once.
  void (async () => {
    try {
      await runChat(req, { job, emit, controller });
    } catch (e) {
      const message = e instanceof AppError ? e.message : "LocalAide could not answer that. Try again.";
      log("error", "chat failed", String(e?.stack ?? e));
      emit({ type: "error", payload: { error: message } });
    } finally {
      job.done = true;
      jobs.delete(jobId);
    }
  })();

  return jobId;
}

async function runChat(req, { job, emit, controller }) {
  const started = Date.now();
  const target = resolveTarget(req);
  const effort = effortOf(req.effort);
  const cfg = loadConfig();
  const mode = modeOf(req.mode);
  const approvalMode = req.approval_mode ?? "ask";
  const timers = {
    plan_auto_accept_secs: Math.min(600, Math.max(0, cfg.plan_auto_accept_secs ?? 0)),
    terminal_approval_secs: Math.min(600, Math.max(0, cfg.terminal_approval_secs ?? 60)),
  };

  // Autonomous gathers sources on its own; the other modes follow the switches.
  // Slice 6: memory settings gate recall — off, or agent access "none",
  // means the agent sees no memory at all; "read" sees it but may not save.
  const memorySettings = loadConfig().memory_settings ?? {};
  const memoryAccess = ["none", "read", "read_write"].includes(memorySettings.agent_access)
    ? memorySettings.agent_access
    : "read_write";
  const memoryOn = memorySettings.enabled !== false && memoryAccess !== "none";
  const memoryLimit = Number.isInteger(memorySettings.per_turn_limit)
    ? Math.min(20, Math.max(0, memorySettings.per_turn_limit))
    : 5;
  const useWeb = req.use_web === true || mode.gathers_web === true;
  const useRecall = memoryOn && req.use_recall !== false && (cfg.developer?.modules?.memory ?? true);
  const useFiles = req.use_files !== false;
  const useSkills = req.use_skills !== false && (cfg.developer?.modules?.skills ?? true);
  const useShell = req.use_shell === true;
  const useSubagents = req.use_subagents !== false;
  const allowedTools = Array.isArray(req.allowed_tools) ? req.allowed_tools : [];

  const toolNames = toolsFor({ useWeb, useRecall, useFiles, useSkills, useShell, useSubagents });
  if (memoryAccess !== "read_write") {
    const at = toolNames.indexOf("save_note");
    if (at >= 0) toolNames.splice(at, 1);
  }
  const tools = schemasFor(toolNames);

  // The user's MCP servers add their tools to the offer. A server that
  // cannot be reached is skipped; the model just doesn't see its tools.
  const mcpRequested = Array.isArray(req.mcp_servers) ? req.mcp_servers : null;
  const mcpSpecs = (cfg.mcp_servers ?? []).length > 0 ? await specsForChat(mcpRequested ?? []) : [];
  for (const spec of mcpSpecs) {
    if (!tools.some((t) => t.function.name === spec.name)) {
      tools.push({
        type: "function",
        function: { name: spec.name, description: spec.description, parameters: spec.parameters },
      });
    }
  }

  // The notes and documents worth showing the model before it answers.
  // Slice 6: the per-turn memory inspector — the UI shows exactly which
  // memories this turn was given, capped by the memory settings limit.
  const recallDetail = useRecall
    ? memoryContextDetail(String(req.message ?? ""), memoryLimit)
    : { text: "", supplied: [] };
  const recall = recallDetail.text;
  if (recallDetail.supplied.length > 0) {
    emit({ type: "memory_used", payload: { supplied: recallDetail.supplied, limit: memoryLimit, access: memoryAccess } });
  }
  // Built-in provider skills the message names (slice 6, row 14).
  let builtinSkills = "";
  if (useSkills) {
    try {
      const slice6 = await import("./slice6.mjs");
      builtinSkills = slice6.builtinSkillContext(String(req.message ?? ""));
    } catch {
      /* built-in skills are best effort; the chat must not fail for them */
    }
  }

  const userPrompt = String(req.system_prompt ?? cfg.chat_system_prompt ?? "").trim();
  let context = [recall, builtinSkills].filter(Boolean).join("\n\n");
  if (req.now) context = `${context ? `${context}\n\n` : ""}[Today is ${req.now}.]`;
  const compact = cfg.use_compact_prompt === true && target.local;
  let systemPrompt = (compact ? composeCompactSystemPrompt : composeSystemPrompt)(userPrompt, mode, context);
  if (!systemPrompt) systemPrompt = "You are LocalAide, a private assistant running on the user's own computer.";

  // Tool guidance rides along when any tool group is on.
  const groups = [
    useWeb && "web", useRecall && "notes", useFiles && "files", useSkills && "skills", useShell && "shell",
    mcpSpecs.length > 0 && "mcp", toolNames.includes("subagent") && "subagents",
  ].filter(Boolean);
  const guidance = (compact ? "" : toolGuidance(groups, mode.id)) || "";
  if (guidance) systemPrompt = `${systemPrompt}\n\n${guidance}`;

  const history = req.resume === true ? (req.history ?? []) : (req.history ?? []);
  const messages = historyToWire(history, systemPrompt);
  const userContent = String(req.message ?? "");
  const images = Array.isArray(req.images) ? req.images : [];
  if (req.resume !== true) {
    messages.push(
      images.length
        ? {
            role: "user",
            content: [
              ...(userContent.trim() ? [{ type: "text", text: userContent }] : []),
              ...images.map((url) => ({ type: "image_url", image_url: { url } })),
            ],
          }
        : { role: "user", content: userContent },
    );
  }

  // Attached text files ride along as part of the message.
  for (const file of req.attachments ?? []) {
    if (file?.text) {
      messages.push({
        role: "user",
        content: `[Attached file: ${file.name}]\n${String(file.text).slice(0, 60_000)}`,
      });
    }
  }

  const maxTokens = Number(req.max_tokens) > 0 ? Number(req.max_tokens) : 4096;
  // Strict keeps the model precise: its temperature is capped at 0.3.
  const requestedTemp = Number(req.temperature);
  let temperature = Number.isFinite(requestedTemp) ? requestedTemp : undefined;
  if (mode.temperature_cap !== null && temperature !== undefined) {
    temperature = Math.min(temperature, mode.temperature_cap);
  }
  // The traits popover's service tier, per model; "auto" is not sent.
  const serviceTier = ["default", "flex", "priority"].includes(String(req.service_tier ?? "").toLowerCase())
    ? String(req.service_tier).toLowerCase()
    : undefined;
  const allowTools = mode.id !== "strict";
  // A chat that works in a project folder jails its file tools there.
  const cwdRoot = req.folder && String(req.folder).trim() ? String(req.folder).trim() : null;

  let round = 0;
  let totalPrompt = null;
  let totalCompletion = 0;
  let firstPrompt = null;
  // The last request's own numbers: they, not the first request's, say how
  // full the window is (each round's prompt carries all earlier tool results).
  let lastUsage = { cached: null, cacheWrite: null, lastCompletion: null };
  let totalReasoning = 0;
  let firstTokenAt = null;
  let toolCallsCount = 0;
  const MAX_ROUNDS = mode.max_rounds;
  // Every source in this answer gets its own [n], across searches and subagents.
  const claimCitations = citationCounter(Number(req.citation_start) || 1);
  // Subagents and look-ups run side by side, a few at a time.
  const subagentGate = makeGate(3);
  const toolGate = makeGate(4);

  while (round < MAX_ROUNDS) {
    round += 1;
    // A steer typed while the answer runs joins the next round.
    while (job.steers.length > 0) {
      const note = job.steers.shift();
      messages.push({ role: "user", content: `[The user added while you were answering: ${note}]` });
      emit({ type: "steered", payload: { text: note } });
    }
    if (controller.signal.aborted) {
      finishRun(emit, req, target, {
        finish: "cancelled", totalPrompt, totalCompletion, firstPrompt, systemPrompt, tools, lastUsage, totalReasoning,
        started, firstTokenAt, toolCallsCount, cancelled: true,
      });
      return;
    }

    // The last round answers from what the tools found, without more tools,
    // instead of ending in "too many steps".
    const finalRound = round === MAX_ROUNDS && round > 1;
    if (finalRound && allowTools && tools.length > 0) {
      messages.push({
        role: "user",
        content: "[You have used every tool step for this answer. Answer now from what you found, and say what is still unknown.]",
      });
    }
    const body = buildBody({
      model: target.model,
      messages,
      maxTokens: maxTokens + thinkingAllowance(effort),
      temperature,
      tools: allowTools && !finalRound ? tools : [],
      effort,
      usage: true,
      forbidTools: false,
      serviceTier,
    });

    emit({ type: "status", payload: { label: round === 1 ? "Thinking" : "Reading the results" } });

    const response = await fetch(target.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(target.bearer ? { Authorization: `Bearer ${target.bearer}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    }).catch((e) => {
      if (e?.name === "AbortError") return null;
      throw new AppError("PROVIDER_UNREACHABLE", "Could not reach the model. Check that it is running.", {
        detail: String(e),
        retryable: true,
      });
    });

    if (!response) {
      finishRun(emit, req, target, {
        finish: "cancelled", totalPrompt, totalCompletion, firstPrompt, systemPrompt, tools, lastUsage, totalReasoning,
        started, firstTokenAt, toolCallsCount, cancelled: true,
      });
      return;
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new AppError(
        response.status === 401 || response.status === 403 ? "PROVIDER_AUTH" : "PROVIDER_ERROR",
        response.status === 401 || response.status === 403
          ? `${target.label} did not accept the key.`
          : `${target.label} answered with an error (${response.status}).`,
        { detail: text.slice(0, 800), retryable: response.status >= 500 || response.status === 429 },
      );
    }

    const calls = new ToolCallAccumulator();
    let content = "";
    let finish = null;
    let roundPrompt = null;
    let roundCompletion = null;
    let roundCache = { cached: null, cacheWrite: null };
    let roundReasoning = 0;

    for await (const frame of readStream(response, { signal: controller.signal })) {
      if (frame.kind === "content") {
        if (firstTokenAt === null) firstTokenAt = Date.now();
        content += frame.text;
        emit({ type: "token", payload: { token: frame.text } });
      } else if (frame.kind === "reasoning") {
        emit({ type: "reasoning", payload: { text: frame.text } });
      } else if (frame.kind === "tool") {
        calls.push(frame);
      } else if (frame.kind === "finish") {
        finish = frame.reason;
      } else if (frame.kind === "usage") {
        roundPrompt = frame.prompt;
        roundCompletion = frame.completion;
        roundCache = { cached: frame.cached ?? null, cacheWrite: frame.cacheWrite ?? null };
        roundReasoning = frame.reasoning ?? 0;
      } else if (frame.kind === "error") {
        throw new AppError("PROVIDER_ERROR", frame.message);
      } else if (frame.kind === "end" && controller.signal.aborted) {
        finishRun(emit, req, target, {
          finish: "cancelled", totalPrompt, totalCompletion, firstPrompt, systemPrompt, tools, lastUsage, totalReasoning,
          started, firstTokenAt, toolCallsCount, cancelled: true,
        });
        return;
      }
    }

    if (roundPrompt !== null) {
      totalPrompt = roundPrompt;
      if (firstPrompt === null) firstPrompt = roundPrompt;
      lastUsage = { ...roundCache, lastCompletion: roundCompletion };
    }
    totalReasoning += roundReasoning;
    totalCompletion += roundCompletion ?? 0;

    const toolCalls = calls.list();
    if (toolCalls.length === 0 || !allowTools) {
      // Announce tool calls the model made but could not run.
      if (content) {
        appendMessage(req.thread_id, { role: "assistant", content, ts: Date.now() });
      }
      finishRun(emit, req, target, {
        finish, totalPrompt, totalCompletion, firstPrompt, systemPrompt, tools, lastUsage, totalReasoning,
        started, firstTokenAt, toolCallsCount, cancelled: false,
      });
      return;
    }

    // Announce each call, then run it (asking first when it changes something).
    messages.push({
      role: "assistant",
      content: content || null,
      tool_calls: toolCalls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    // Calls that only look things up (and subagents) run side by side; the
    // rest run in order, because they may ask first. Every call gets exactly
    // one tool message back, or the next request fails.
    const running = [];
    const answerTool = (callId, text) => messages.push({ role: "tool", tool_call_id: callId, content: text });

    for (const call of toolCalls) {
      if (controller.signal.aborted) {
        answerTool(call.id, "Stopped by the user.");
        continue;
      }
      const spec = TOOLS[call.name] ?? mcpSpecs.find((s) => s.name === call.name);
      if (!spec) {
        answerTool(call.id, `There is no tool called ${call.name}. Use only the tools you were given.`);
        continue;
      }
      let args = {};
      let badArgs = null;
      try {
        const parsed = JSON.parse(call.arguments || "{}");
        args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch (e) {
        badArgs = String(e?.message ?? e);
      }
      const isMcp = Boolean(spec.serverId);

      // ask_user and the plan tools talk to the UI, not the disk.
      if (call.name === "ask_user") {
        const questions = Array.isArray(args.questions) ? args.questions : [];
        const first = questions[0];
        if (first) {
          emit({
            type: "question",
            payload: {
              id: call.id,
              question: String(first.question ?? ""),
              options: (first.options ?? []).map((o) => (typeof o === "string" ? o : o.label)),
              multiple: first.multiple === true,
              items: questions.map((q) => ({
                id: String(q.id ?? ""),
                header: String(q.header ?? ""),
                question: String(q.question ?? ""),
                options: (q.options ?? []).map((o) => ({
                  label: String(o?.label ?? o ?? ""),
                  description: o?.description ?? null,
                  recommended: o?.recommended === true,
                })),
                multiple: q.multiple === true,
              })),
            },
          });
          // The question also waits in the decision inbox (slice 8), where
          // it can be answered away from the chat. Answering there appends
          // the answer to this thread; the turn already moved on, so the
          // model sees it next turn. A store failure never breaks the turn.
          try {
            createDecisionItem({
              kind: "user_input",
              title: String(first.question ?? "A question from the chat").slice(0, 200),
              detail: questions.map((q) => `${q.header ? `${q.header}: ` : ""}${q.question ?? ""}`).join("\n").slice(0, 2000),
              options: (first.options ?? []).map((o) => String(o?.label ?? o ?? "")).filter(Boolean),
              thread_id: req.thread_id ?? null,
              source: "ask_user",
            });
          } catch (e) {
            log("warn", "decision inbox: could not record an ask_user question", String(e?.message ?? e));
          }
        }
        answerTool(call.id, first ? "The question is shown to the user." : "No question was given, so nothing was shown.");
        continue;
      }
      if (call.name === "todo_write") {
        emit({ type: "todos", payload: { items: Array.isArray(args.items) ? args.items : [] } });
        answerTool(call.id, "The plan is shown.");
        continue;
      }

      const title = spec.title ?? call.name;
      emit({
        type: "tool_call",
        payload: {
          id: call.id,
          name: call.name,
          title,
          detail: toolDetail(call.name, args, isMcp),
          group: spec.group ?? "chat",
          arguments: call.arguments,
        },
      });

      // Arguments that are not JSON go back to the model to fix, instead of
      // running the tool with nothing.
      if (badArgs !== null) {
        const summary = "The tool input was not valid JSON.";
        emit({ type: "tool_result", payload: { id: call.id, ok: false, summary, output: "" } });
        answerTool(call.id, `${summary} Call ${call.name} again with a JSON object as its arguments. (${badArgs.slice(0, 160)})`);
        continue;
      }

      // Plan mode refuses anything that changes something, outright.
      const writes = new Set(["write_file", "run_command", "save_note", "learn_skill"]);
      if (approvalMode === "plan" && writes.has(call.name)) {
        const summary = "Plan mode is on, so nothing was changed. Describe the change and ask first.";
        emit({ type: "tool_result", payload: { id: call.id, ok: false, summary, output: "" } });
        answerTool(call.id, summary);
        continue;
      }

      // Approval: anything that changes something asks, unless the mode or
      // an explicit allow for this chat says otherwise.
      const approval = needsApprovalFor(spec, call, args, approvalMode, allowedTools, timers);
      let decision = "approve";
      if (approval) {
        decision = await askApproval(emit, {
          id: call.id,
          title,
          detail: String(args.path ?? args.command ?? args.query ?? ""),
          preview: call.arguments.slice(0, 600),
          timer: typeof approval === "object" ? approval.timer : 0,
          threadId: req.thread_id ?? null,
          signal: controller.signal,
        });
      }

      if (decision !== "approve") {
        const summary = decision === "stopped" ? "Stopped." : decision === "timeout" ? "No answer, so it was skipped." : "You said no.";
        emit({ type: "tool_result", payload: { id: call.id, ok: false, summary, output: "" } });
        answerTool(call.id, summary);
        continue;
      }

      toolCallsCount += 1;

      // An MCP tool runs on its server; the server's auto_approve decides
      // whether the call asked first (it did, unless the server is trusted).
      // A server that fails or hangs fails this call only, not the answer.
      if (isMcp) {
        let result;
        try {
          result = await untilStopped(runChatTool(call.name, args, { spec }), controller.signal);
        } catch (e) {
          result = { ok: false, text: controller.signal.aborted ? "Stopped." : String(e?.message ?? e ?? "The tool failed.") };
        }
        const output = String(result.text ?? "").slice(0, 60_000);
        const summary = result.ok ? (output.split("\n")[0] ?? "Done").slice(0, 120) || "Done" : output.slice(0, 200) || "The tool failed.";
        emit({
          type: "tool_result",
          payload: { id: call.id, ok: result.ok, summary, output },
        });
        answerTool(call.id, output || summary);
        continue;
      }

      // learn_skill talks to the skills service and reports its change, so
      // the Skills screen's Undo can revert it.
      if (call.name === "learn_skill") {
        try {
          const learned = learnSkill(args.name, args.description, args.instructions);
          emit({
            type: "skill_change",
            payload: {
              id: call.id,
              change_id: learned.changeId,
              name: learned.skill.name,
              action: learned.created ? "created" : "updated",
            },
          });
          emit({
            type: "tool_result",
            payload: {
              id: call.id,
              ok: true,
              summary: learned.created ? `Saved skill ${learned.skill.name}` : `Updated skill ${learned.skill.name}`,
              output: learned.skill.body.slice(0, 2000),
            },
          });
          answerTool(call.id, `Saved skill "${learned.skill.name}".`);
        } catch (e) {
          const summary = e?.message ?? "The skill could not be saved.";
          emit({ type: "tool_result", payload: { id: call.id, ok: false, summary, output: "" } });
          answerTool(call.id, summary);
        }
        continue;
      }

      // A subagent works on one self-contained job and reports back. Several
      // subagents in one round work at the same time.
      if (call.name === "subagent") {
        running.push(
          subagentGate(async () => {
            const result = await runSubagent(target, call, args, emit, controller.signal, req.thread_id ?? null, {
              useWeb,
              useRecall,
              cwdRoot,
              claimCitations,
              now: req.now ?? null,
            });
            emit({
              type: "tool_result",
              payload: { id: call.id, ok: result.ok, summary: result.summary, output: result.output },
            });
            answerTool(call.id, result.output || result.summary);
          }),
        );
        continue;
      }

      const runBuiltin = async () => {
        const result = await runTool(call.name, args, {
          approved: true,
          signal: controller.signal,
          cwdRoot,
          claimCitations,
        });
        emit({
          type: "tool_result",
          payload: { id: call.id, ok: result.ok, summary: result.summary, output: result.output },
        });
        // The answer can show where its facts came from.
        for (const citation of result.citations ?? []) {
          emit({ type: "citation", payload: citation });
        }
        answerTool(call.id, result.output || result.summary);
      };
      // Look-ups that change nothing run side by side; the rest in order.
      if (!spec.risky) running.push(toolGate(runBuiltin));
      else await runBuiltin();
    }
    if (running.length > 0) await Promise.all(running);
  }

  emit({ type: "error", payload: { error: "That took too many steps. Try a smaller request." } });
}

/** The one-line detail a tool card shows under its title. */
function toolDetail(name, args, isMcp) {
  if (name === "subagent") return String(args.title ?? args.task ?? "").slice(0, 120);
  const value = args.path ?? args.query ?? args.command ?? args.url;
  if (value !== undefined && value !== null) return String(value).slice(0, 300);
  return isMcp ? JSON.stringify(args).slice(0, 120) : "";
}

/** Resolves with the promise, or rejects as soon as the user presses Stop. */
function untilStopped(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new AppError("CANCELLED", "Stopped."));
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(new AppError("CANCELLED", "Stopped."));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Runs at most `limit` of the given jobs at once. */
export function makeGate(limit) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= limit || queue.length === 0) return;
    active += 1;
    const { job, resolve, reject } = queue.shift();
    Promise.resolve()
      .then(job)
      .then(resolve, reject)
      .finally(() => {
        active -= 1;
        next();
      });
  };
  return (job) =>
    new Promise((resolve, reject) => {
      queue.push({ job, resolve, reject });
      next();
    });
}

/** Maps over items with at most `limit` running at once, keeping the order. */
export async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

/** Hands out citation numbers, so every source in one answer has its own [n]. */
export function citationCounter(start = 1) {
  let nextIndex = Math.max(1, Math.trunc(start) || 1);
  return (count) => {
    const first = nextIndex;
    nextIndex += Math.max(0, Math.trunc(count) || 0);
    return first;
  };
}


/** The done event plus the usage record, from one place. */
function finishRun(
  emit,
  req,
  target,
  { finish, totalPrompt, totalCompletion, firstPrompt, systemPrompt, tools, lastUsage, totalReasoning, started, firstTokenAt, toolCallsCount, cancelled },
) {
  if (totalPrompt !== null) {
    emit({
      type: "done",
      payload: {
        finish_reason: finish ?? "stop",
        total_tokens: totalCompletion,
        prompt_tokens: totalPrompt,
        // Cache reads and writes are a subset of prompt_tokens, never extra.
        cache_tokens: lastUsage.cached,
        cache_write_tokens: lastUsage.cacheWrite,
        first_prompt_tokens: firstPrompt,
        // The last request's answer, reasoning included, and the thinking
        // tokens of the whole answer.
        last_completion_tokens: lastUsage.lastCompletion,
        reasoning_tokens: totalReasoning,
        // The window the engine really got, when this backend knows it.
        context_limit: target.local ? (engineStatus().context ?? null) : null,
        system_tokens: Math.ceil(systemPrompt.length / 4),
        tool_tokens: Math.ceil(JSON.stringify(tools).length / 4),
      },
    });
  } else {
    emit({ type: "done", payload: { finish_reason: finish ?? "stop", total_tokens: totalCompletion } });
  }
  const ms = Math.max(0, Date.now() - started);
  const tokS = ms > 0 && totalCompletion > 0 ? totalCompletion / (ms / 1000) : null;
  recordUsage({
    model: target.model || target.label,
    provider: target.providerId ? target.label : "This computer",
    local: !target.providerId,
    input_tokens: totalPrompt ?? 0,
    output_tokens: totalCompletion,
    ms,
    ttft_ms: firstTokenAt !== null ? firstTokenAt - started : null,
    tok_s: tokS,
    cancelled,
    tool_calls: toolCallsCount,
    source: "chat",
    folder: req.folder ?? null,
    session: req.thread_id ?? null,
  });
}

// A sub-agent gets read-only tools only: it can search the web (when the
// chat's Web switch is on), read pages and files, and recall notes — never
// change anything, never spawn its own sub-agents. The loop is bounded so a
// chatty model cannot run forever; when it runs out of steps it still has
// to write its report from what it found.
const SUBAGENT_MAX_STEPS = 10;
const SUBAGENT_MAX_TOKENS = 4096;
/** Tool calls one sub-agent runs side by side within one step. */
const SUBAGENT_PARALLEL_TOOLS = 4;

/** What a sub-agent is told, from the tools it really has. */
export function subagentSystemPrompt({ web = true, recall = true } = {}) {
  const can = [
    web && "search the web and read web pages",
    recall && "search the user's saved notes and documents",
    "read and list files in the chat's folder",
  ].filter(Boolean);
  return [
    `You are a research helper inside LocalAide, doing one job for the main assistant. You can ${can.join(", ")}.`,
    "Use the tools whenever the job needs facts you do not already have. Call several tools at once when the look-ups do not depend on each other, and read the most promising pages instead of trusting snippets.",
    "When you have enough, reply with a compact report: the findings first, then anything still uncertain. Cite sources as [n] with the numbers the tool results give, exactly as given.",
    "You cannot change files or settings; say so if the job needs that.",
    web ? "" : "Web access is off for this chat, so you cannot search the web. If the job needs the web, say that the user can switch on Web in the chat box.",
  ].filter(Boolean).join(" ");
}

const STEP_LABELS = {
  web_search: "Searching",
  read_url: "Reading",
  recall: "Searching notes",
  read_file: "Reading file",
  list_files: "Listing",
};

/** Hands one self-contained job to a helper that works on its own. */
export async function runSubagent(target, call, args, emit, signal, parentThreadId = null, deps = {}) {
  const completeFn = deps.complete ?? complete;
  const runToolFn = deps.runTool ?? runTool;
  const memorySettings = loadConfig().memory_settings ?? {};
  const memoryOn = memorySettings.enabled !== false && memorySettings.agent_access !== "none";
  const useRecall = memoryOn && deps.useRecall !== false;
  const useWeb = deps.useWeb !== false;
  const toolSchemas = deps.tools ?? schemasFor(subagentTools({ useRecall, useWeb }));
  const allowed = new Set(toolSchemas.map((t) => t.function.name));
  const claimCitations = deps.claimCitations ?? citationCounter();
  const title = String(args.title ?? "").trim() || "Subagent";
  const task = String(args.task ?? "").trim();
  subagentStart({ id: call.id, parentThreadId, title, task });
  let totalTokens = 0;
  const step = (text, tokens) => {
    subagentStep(call.id, text);
    emit({ type: "subagent_step", payload: { id: call.id, step: text, ...(tokens !== undefined ? { tokens } : {}) } });
  };
  const fail = (message, partial = "") => {
    step(`Stopped: ${message}`, totalTokens || undefined);
    subagentFinish(call.id, { summary: message, output: partial || null, ok: false });
    return {
      ok: false,
      summary: `${title}: ${message}`.slice(0, 200),
      output: partial ? `${partial}\n\n(The helper stopped early: ${message})` : `The helper could not finish: ${message}`,
    };
  };

  if (!task) return fail("it was given no task.");
  step(`Starting: ${title}`);
  const today = deps.now ? ` Today is ${String(deps.now).slice(0, 80)}.` : "";
  const messages = [
    { role: "system", content: subagentSystemPrompt({ web: allowed.has("web_search"), recall: allowed.has("recall") }) + today },
    { role: "user", content: task },
  ];
  let content = "";
  const ask = async (tools) => {
    const result = await completeFn(target.url, {
      bearer: target.bearer,
      body: buildBody({
        model: target.model,
        messages,
        maxTokens: SUBAGENT_MAX_TOKENS,
        effort: { kind: "off", level: null },
        tools,
      }),
      signal,
    });
    totalTokens += (result.usage?.prompt ?? 0) + (result.usage?.completion ?? 0);
    if (String(result.content ?? "").trim()) content = String(result.content);
    return result;
  };

  try {
    let reported = false;
    for (let round = 0; round < SUBAGENT_MAX_STEPS; round += 1) {
      if (signal?.aborted) break;
      const result = await ask(toolSchemas);
      const calls = (result.toolCalls ?? []).filter((c) => c.name);
      if (calls.length === 0) {
        reported = true;
        break;
      }
      messages.push({
        role: "assistant",
        content: result.content || null,
        tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
      });
      const outputs = await mapLimit(calls, SUBAGENT_PARALLEL_TOOLS, async (toolCall) => {
        if (!allowed.has(toolCall.name)) {
          step(`Skipped ${toolCall.name}: not available to a sub-agent`);
          return toolCall.name === "web_search" || toolCall.name === "read_url"
            ? "Web access is off for this chat, so that tool is not available."
            : "That tool is not available to a sub-agent.";
        }
        let parsed = {};
        try {
          parsed = JSON.parse(toolCall.arguments || "{}") ?? {};
        } catch {
          step(`Skipped ${toolCall.name}: its input was not valid JSON`);
          return "The tool input was not valid JSON. Call it again with a JSON object.";
        }
        const detail = String(parsed.query ?? parsed.url ?? parsed.path ?? "");
        step(`${STEP_LABELS[toolCall.name] ?? `Using ${toolCall.name}`}${detail ? `: ${detail.slice(0, 80)}` : ""}`);
        const toolResult = await runToolFn(toolCall.name, parsed, {
          approved: true,
          signal,
          cwdRoot: deps.cwdRoot ?? null,
          claimCitations,
        });
        if (!toolResult.ok) step(`${STEP_LABELS[toolCall.name] ?? toolCall.name} failed: ${String(toolResult.summary ?? "").slice(0, 100)}`);
        for (const citation of toolResult.citations ?? []) emit({ type: "citation", payload: citation });
        return String(toolResult.output || toolResult.summary || "").slice(0, 60_000) || "The tool returned nothing.";
      });
      calls.forEach((toolCall, i) => messages.push({ role: "tool", tool_call_id: toolCall.id, content: outputs[i] }));
    }

    if (signal?.aborted) return fail("the answer was stopped.", content.trim());

    // Out of steps with tools still wanted: the report is written from what
    // the helper has, without more tools.
    if (!reported) {
      step("Writing the report");
      messages.push({
        role: "user",
        content: "You have used every tool step. Write your report now from what you found, citing sources as [n]. Say what you could not find.",
      });
      await ask([]);
    }
  } catch (e) {
    if (signal?.aborted || e?.name === "AbortError") return fail("the answer was stopped.", content.trim());
    log("warn", "subagent failed", String(e?.stack ?? e));
    return fail(String(e?.message ?? e ?? "the model did not answer.").slice(0, 300), content.trim());
  }

  step("Reporting back", totalTokens || undefined);
  const out = {
    ok: true,
    summary: title,
    output: content.trim() || "The helper had nothing to report.",
  };
  subagentFinish(call.id, { summary: out.summary, output: out.output, ok: true });
  return out;
}

/** Titles and one-line helpers, on whatever model is loaded. */
export async function quickAnswer(prompt, { maxTokens = 200, system, target } = {}) {
  const resolved = resolveTarget(target ? { target } : {});
  const result = await complete(resolved.url, {
    bearer: resolved.bearer,
    body: buildBody({
      model: resolved.model,
      messages: [
        ...(system ? [{ role: "system", content: system }] : []),
        { role: "user", content: prompt },
      ],
      maxTokens,
      effort: { kind: "off", level: null },
      tools: [],
    }),
  });
  return result.content.trim();
}

/** One summarizing pass, for the Summarize button. */
export async function summarize(text, maxWords = 256) {
  const resolved = resolveTarget({});
  const result = await complete(resolved.url, {
    bearer: resolved.bearer,
    body: buildBody({
      model: resolved.model,
      messages: [
        { role: "system", content: "You are a concise summarizer. Summarize the following text in a few clear sentences:" },
        { role: "user", content: String(text ?? "") },
      ],
      maxTokens: Math.max(64, Math.min(2048, Math.round(maxWords) * 4)),
      temperature: 0.3,
      effort: { kind: "off", level: null },
      tools: [],
    }),
  });
  return result.content.trim();
}

/** A thread exists before its first message is appended. */
export function ensureThreadFor(threadId) {
  if (!threadId) return;
  ensureThread(threadId);
}

/** Whether a thread has any messages (the resume check). */
export const threadHasMessages = (threadId) => (readThread(threadId)?.messages?.length ?? 0) > 0;
