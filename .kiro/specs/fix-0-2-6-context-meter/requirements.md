# Requirements: 0.2.6 context meter

The context meter was far off after tool-heavy and thinking answers. It follows OpenCode now.

- R1 The meter anchors to the LAST request's prompt (`prompt_tokens`), which holds every tool result of the answer. The first request only calibrates the text estimate.
- R2 Cache read/write counts come from the provider through the usage frame and are a subset of input, never added on top.
- R3 Reasoning tokens count as output, for the latest answer and for stored answers.
- R4 The percentage is not clamped at 100. `overflow` still marks the won't-fit state.
- R5 The limit is the window the engine really got (`context_limit` in the done event, from the loaded engine's `-c`), with the catalog hint as fallback.
- R6 Arabic is estimated at about one character a token. The calibration range is 0.5 to 2.5.
