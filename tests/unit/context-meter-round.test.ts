import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatMessage } from "../../src/lib/api/bindings.ts";
import { calibration, contextUsage, estimateTokens, type MeasuredPrompt } from "../../src/lib/contextUsage.ts";
import { normalizeUsage } from "../../electron/services/stream.mjs";

const msg = (role: string, content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role, content, ts: Math.random(), ...extra });

// The measurement ChatScreen stores from a done event.
const measure = (
  messages: ChatMessage[],
  done: { prompt_tokens: number; first_prompt_tokens: number; last_completion_tokens?: number; context_limit?: number },
): MeasuredPrompt => ({
  tokens: done.prompt_tokens,
  upTo: messages.length - 1,
  from: 0,
  anchor: messages[messages.length - 2]?.ts,
  output: done.last_completion_tokens ?? null,
  limit: done.context_limit ?? null,
});

test("a multi-round tool answer is measured by its LAST prompt, not the first", () => {
  const messages = [msg("user", "read the logs"), msg("assistant", "x".repeat(400))];
  // Round 1 took 1,200 tokens; the tool results made round 3's prompt 41,000.
  const m = measure(messages, { prompt_tokens: 41_000, first_prompt_tokens: 1200, last_completion_tokens: 100 });
  const u = contextUsage(messages, 128_000, { measured: m });
  assert.equal(u.measured, true);
  // Last prompt + the last request's own answer, within a small tolerance.
  assert.ok(Math.abs(u.used - 41_100) <= 50, `used ${u.used}`);
  const firstAnchored = contextUsage(messages, 128_000, { measured: { ...m, tokens: 1200 } });
  assert.ok(u.used - firstAnchored.used > 39_000, "anchoring to the first prompt undercounts by all the tool output");
});

test("a thinking model's reasoning tokens count as output", () => {
  const messages = [msg("user", "hard question"), msg("assistant", "short answer")];
  // 3,000 completion tokens, nearly all of them thinking that is not in the text.
  const u = contextUsage(messages, 100_000, { measured: measure(messages, { prompt_tokens: 2000, first_prompt_tokens: 2000, last_completion_tokens: 3000 }) });
  assert.ok(u.used >= 5000, `used ${u.used}`);
  // Without a measurement, the stored reasoning count still adds up.
  const plain = contextUsage([msg("user", "q"), msg("assistant", "a")], 100_000);
  const thinking = contextUsage([msg("user", "q"), msg("assistant", "a", { stats: { tokens: 2500, reasoningTokens: 2400, ms: 1, firstTokenMs: null } })], 100_000);
  assert.equal(thinking.used - plain.used, 2400);
});

test("the percentage is not clamped at 100", () => {
  const messages = [msg("user", "x".repeat(40_000))];
  const u = contextUsage(messages, 4000);
  assert.ok(u.percent > 100, `percent ${u.percent}`);
  assert.equal(u.overflow, true);
});

test("Arabic text is estimated at about one token per character", () => {
  const arabic = "مرحبا بكم في التطبيق ".repeat(100);
  const chars = [...arabic].length;
  assert.ok(estimateTokens(arabic) >= chars * 0.8, `${estimateTokens(arabic)} for ${chars} chars`);
  const history = Array.from({ length: 6 }, (_, i) => msg(i % 2 ? "assistant" : "user", arabic));
  assert.ok(contextUsage(history, 100_000).used >= chars * 6 * 0.8);
  assert.equal(estimateTokens("hello world!"), 3, "English stays at four characters a token");
  assert.equal(calibration(2000, 1000), 2, "the calibration range reaches past 1.8");
});

test("the limit recorded with the measurement is kept on it", () => {
  const messages = [msg("user", "q"), msg("assistant", "a")];
  const m = measure(messages, { prompt_tokens: 500, first_prompt_tokens: 500, context_limit: 8192 });
  assert.equal(m.limit, 8192);
});

test("provider usage: cache is a subset of the input, reasoning of the output", () => {
  const openAi = normalizeUsage({
    prompt_tokens: 1000,
    completion_tokens: 300,
    prompt_tokens_details: { cached_tokens: 800 },
    completion_tokens_details: { reasoning_tokens: 200 },
  });
  assert.deepEqual(openAi, { prompt: 1000, completion: 300, cached: 800, cacheWrite: null, reasoning: 200 });
  // Anthropic-style usage leaves the cache out of input_tokens: fold it in.
  const anthropic = normalizeUsage({ input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 800, cache_creation_input_tokens: 100 });
  assert.equal(anthropic.prompt, 1000);
  assert.equal(anthropic.cached, 800);
  assert.equal(anthropic.cacheWrite, 100);
  assert.equal(normalizeUsage(null).prompt, null);
});
