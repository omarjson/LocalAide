// The OpenAI-compatible streaming client: one SSE reader that every
// provider (local llama-server, Ollama, LM Studio, LiteLLM, OpenRouter,
// OpenAI, Groq, anything else) goes through. Ported from openai_stream.rs.

import { AppError } from "../core/errors.mjs";

/** How hard the model thinks. */
export const effortOf = (value) => {
  const v = (value ?? "").trim().toLowerCase();
  if (!v || v === "auto" || v === "default") return { kind: "auto", level: null };
  if (v === "off" || v === "none") return { kind: "off", level: null };
  return { kind: "level", level: v };
};

export const thinkingAllowance = (effort) => {
  if (effort.kind === "off") return 0;
  if (effort.kind === "auto") return 4096;
  return { minimal: 1024, low: 2048, medium: 4096, high: 8192 }[effort.level] ?? 12288;
};

/** The request body for one round. */
export function buildBody({ model, messages, maxTokens, temperature, tools, effort, usage, forbidTools, stream = true, serviceTier }) {
  const body = { model: model || undefined, messages, stream };
  if (Number.isFinite(maxTokens) && maxTokens > 0) body.max_tokens = Math.round(maxTokens);
  if (Number.isFinite(temperature)) body.temperature = temperature;
  if (tools?.length && !forbidTools) body.tools = tools;
  if (effort.kind === "level") body.reasoning_effort = effort.level;
  if (effort.kind === "off") body.reasoning_effort = "none";
  // A per-model service tier (OpenAI-style: default / flex / priority).
  // Only sent when the user picked one; "auto" means the provider decides.
  if (serviceTier) body.service_tier = serviceTier;
  if (usage) body.stream_options = { include_usage: true };
  for (const key of Object.keys(body)) if (body[key] === undefined) delete body[key];
  return body;
}

/**
 * Reads one SSE response and yields deltas as they arrive.
 * Handles: data: {...} frames, [DONE], a clean close without [DONE], and
 * providers that send a whole JSON object instead of a stream.
 */
export async function* readStream(response, { signal, requireDone = false } = {}) {
  if (!response.body) throw AppError.internal("The provider sent no answer body.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sawDone = false;
  let sawData = false;
  // The data: lines of the event being read; an event ends at a blank line.
  let eventData = [];
  let eventName = "";
  // Lines that are not SSE at all: a provider that ignored stream:true.
  let plain = "";

  const flushEvent = function* () {
    if (eventData.length === 0) {
      eventName = "";
      return;
    }
    const payload = eventData.join("\n").trim();
    const name = eventName;
    eventData = [];
    eventName = "";
    if (!payload) return;
    if (payload === "[DONE]") {
      sawDone = true;
      yield { kind: "done" };
      return;
    }
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      return;
    }
    sawData = true;
    if (name === "error" && !json?.error) {
      yield { kind: "error", message: String(json?.message ?? payload).slice(0, 500) };
      return;
    }
    yield* framesOf(json);
  };

  const handleLine = function* (rawLine) {
    const line = rawLine.replace(/\r$/, "");
    if (line.trim() === "") {
      yield* flushEvent();
      return;
    }
    if (line.startsWith(":")) return;
    if (line.startsWith("data:")) {
      const value = line.slice(5).replace(/^ /, "");
      // Most providers send one JSON object per data: line without the
      // blank separator; a complete object is an event on its own.
      if (eventData.length === 0 && value.trim() !== "[DONE]") {
        const trimmed = value.trim();
        if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
          try {
            JSON.parse(trimmed);
            eventData.push(trimmed);
            yield* flushEvent();
            return;
          } catch {
            /* part of a multi-line event */
          }
        }
      }
      if (value.trim() === "[DONE]") {
        yield* flushEvent();
        sawDone = true;
        yield { kind: "done" };
        return;
      }
      eventData.push(value);
      return;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
      return;
    }
    if (/^(id|retry):/.test(line)) return;
    if (!sawData && plain.length < 4 * 1024 * 1024) plain += `${line}\n`;
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 1);
        for (const frame of handleLine(line)) {
          yield frame;
          if (frame.kind === "done") return;
        }
      }
    }
    if (!signal?.aborted) {
      buffer += decoder.decode();
      if (buffer) for (const frame of handleLine(buffer)) yield frame;
      for (const frame of flushEvent()) yield frame;
      // A whole JSON answer instead of a stream (a proxy that ignored stream:true).
      if (!sawData && !sawDone && plain.trim()) {
        try {
          yield* framesOf(JSON.parse(plain));
        } catch {
          /* not JSON either: nothing to show */
        }
      }
    }
  } catch (e) {
    // Stop aborts the body read; that is an end, not a failure.
    if (!(e?.name === "AbortError" || signal?.aborted)) throw e;
  } finally {
    reader.cancel().catch(() => {});
  }

  yield { kind: "end", sawDone, requireDone };
}

/** Turns one wire chunk into deltas. */
function* framesOf(json) {
  if (json?.error) {
    yield { kind: "error", message: String(json.error.message ?? json.error) };
    return;
  }
  const choice = json?.choices?.[0];
  const delta = choice?.delta ?? choice?.message ?? {};
  if (typeof delta.content === "string" && delta.content) {
    yield { kind: "content", text: delta.content };
  } else if (Array.isArray(delta.content)) {
    const text = delta.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("");
    if (text) yield { kind: "content", text };
  }
  // DeepSeek, vLLM and others put thinking in reasoning_content.
  const reasoning = delta.reasoning_content ?? delta.reasoning;
  if (typeof reasoning === "string" && reasoning) {
    yield { kind: "reasoning", text: reasoning };
  }
  for (const call of delta.tool_calls ?? []) {
    yield {
      kind: "tool",
      // Some servers (older Ollama, a few proxies) leave out the index and
      // send each call whole; the accumulator tells them apart.
      index: Number.isInteger(call.index) ? call.index : null,
      id: call.id ?? null,
      name: call.function?.name ?? null,
      arguments: call.function?.arguments ?? "",
    };
  }
  if (choice?.finish_reason) yield { kind: "finish", reason: choice.finish_reason };
  if (json?.usage) {
    yield { kind: "usage", ...normalizeUsage(json.usage) };
  }
}

/** Collects tool-call fragments into complete calls. */
export class ToolCallAccumulator {
  constructor() {
    this.calls = new Map();
    this.lastKey = null;
    this.nextFree = 0;
  }
  /** Where a fragment without an index belongs: a new call or the last one. */
  slotFor(frame) {
    if (frame.index !== null && frame.index !== undefined) return frame.index;
    const last = this.lastKey === null ? null : this.calls.get(this.lastKey);
    const complete = (text) => {
      if (!text?.trim()) return false;
      try {
        JSON.parse(text);
        return true;
      } catch {
        return false;
      }
    };
    const startsNew =
      !last ||
      (frame.id && last.id && frame.id !== last.id) ||
      (frame.name && last.name && complete(last.arguments));
    if (!startsNew) return this.lastKey;
    while (this.calls.has(this.nextFree)) this.nextFree += 1;
    return this.nextFree;
  }
  push(frame) {
    const key = this.slotFor(frame);
    const current = this.calls.get(key) ?? { id: null, name: "", arguments: "" };
    if (frame.id) current.id = frame.id;
    if (frame.name) current.name = frame.name;
    current.arguments += frame.arguments ?? "";
    this.calls.set(key, current);
    this.lastKey = key;
  }
  list() {
    const seen = new Set();
    return [...this.calls.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call], i) => {
        // Ids must be unique: the next request answers each one by id.
        let id = call.id || `call_${i}`;
        while (seen.has(id)) id = `${id}_${i}`;
        seen.add(id);
        return { id, name: call.name, arguments: call.arguments || "{}" };
      })
      .filter((call) => call.name);
  }
}

/** One non-streamed request, for titles, summaries and chores. */
export async function complete(url, { bearer, body, signal, timeoutMs = 120_000 }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
      body: JSON.stringify({ ...body, stream: false }),
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new AppError("PROVIDER_ERROR", `The provider answered ${response.status}.`, {
        detail: text.slice(0, 500),
        retryable: response.status >= 500 || response.status === 429,
      });
    }
    const raw = await response.text();
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new AppError("PROVIDER_ERROR", "The provider sent an answer LocalAide could not read.", { detail: raw.slice(0, 500), retryable: true });
    }
    if (json?.error) {
      throw new AppError("PROVIDER_ERROR", String(json.error.message ?? json.error).slice(0, 300), { retryable: false });
    }
    const message = json?.choices?.[0]?.message ?? {};
    const content = Array.isArray(message.content)
      ? message.content.map((part) => (typeof part?.text === "string" ? part.text : "")).join("")
      : String(message.content ?? "");
    return {
      content,
      reasoning: String(message.reasoning_content ?? message.reasoning ?? ""),
      toolCalls: (message.tool_calls ?? []).map((call, i) => ({
        id: call.id ?? `call_${i}`,
        name: call.function?.name ?? "",
        arguments: call.function?.arguments ?? "{}",
      })),
      finishReason: json?.choices?.[0]?.finish_reason ?? null,
      usage: normalizeUsage(json?.usage),
    };
  } catch (e) {
    if (e?.name === "AbortError") {
      if (signal?.aborted) {
        const stopped = new AppError("CANCELLED", "Stopped.");
        stopped.name = "AbortError";
        throw stopped;
      }
      throw new AppError("PROVIDER_TIMEOUT", `The model took longer than ${Math.round(timeoutMs / 1000)} s to answer.`, { retryable: true });
    }
    if (e instanceof AppError) throw e;
    throw new AppError("PROVIDER_UNREACHABLE", "Could not reach the model. Check that it is running.", { detail: String(e?.cause ?? e), retryable: true });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}


/**
 * One provider usage object as `{ prompt, completion, cached, cacheWrite, reasoning }`.
 * Same model as OpenCode: `prompt` is the whole input, and cache reads and
 * writes are a subset of it, never added on top. OpenAI-style APIs already
 * count cached tokens inside `prompt_tokens`. Anthropic-style usage
 * (`cache_read_input_tokens` / `cache_creation_input_tokens` beside an
 * `input_tokens` that leaves them out) is folded in here. `completion`
 * includes `reasoning`, which is reported separately for display.
 */
export function normalizeUsage(usage) {
  if (!usage || typeof usage !== "object") {
    return { prompt: null, completion: null, cached: null, cacheWrite: null, reasoning: null };
  }
  const num = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  const details = usage.prompt_tokens_details ?? {};
  const openAiStyle = num(usage.prompt_tokens) !== null;
  const cacheRead = num(details.cached_tokens) ?? num(usage.cache_read_input_tokens);
  const cacheWrite = num(usage.cache_creation_input_tokens) ?? num(details.cache_write_tokens);
  let prompt = num(usage.prompt_tokens) ?? num(usage.input_tokens);
  if (!openAiStyle && prompt !== null) prompt += (cacheRead ?? 0) + (cacheWrite ?? 0);
  return {
    prompt,
    completion: num(usage.completion_tokens) ?? num(usage.output_tokens),
    cached: cacheRead,
    cacheWrite,
    reasoning: num(usage.completion_tokens_details?.reasoning_tokens) ?? num(usage.reasoning_tokens),
  };
}
