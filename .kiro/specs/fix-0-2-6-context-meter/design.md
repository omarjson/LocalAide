# Design: 0.2.6 context meter

Formula (OpenCode): input = prompt (cache read/write inside it), output = completion + reasoning, total = input + output, usage = total / limit of the model that produced the measurement.

- `electron/services/stream.mjs`: `normalizeUsage` returns prompt, completion, cached, cacheWrite, reasoning. Anthropic-style usage, where input leaves the cache out, is folded into prompt.
- `electron/services/chat.mjs`: keeps the last round's cache and completion. The done event adds `cache_tokens`, `cache_write_tokens`, `last_completion_tokens`, `reasoning_tokens`, `context_limit`.
- `src/lib/contextUsage.ts`: `MeasuredPrompt` gains `output` and `limit`. Measured usage is last prompt + last completion + an estimate of what came after. `messageTokens` adds stored reasoning tokens. Arabic factor. Percent unclamped.
- `src/screens/ChatScreen.svelte`: stores the last prompt as the measurement, uses `contextLimit` (measured limit, then catalog) for the meter and compaction.

Choices: "latest assistant message after compaction" maps to the latest answer measurement, which is dropped when compaction changes the cut. The context limit is only known to the backend for the local engine; online providers use the catalog value.
