# Requirements: 0.2.6 bug-fix round 3

Found by running the rebuilt 0.2.6 draft on an Intel Mac. Google Gemini answered "Invalid JSON payload received. Parsing terminated before end of input." followed by garbled fragments.

- **R1** Gemini live transcription never sends raw binary audio. Every audio piece goes out as the JSON `realtimeInput` envelope, whether it arrives before or after the socket is ready.
- **R2** Audio pushed before the socket is open or Gemini's setup is complete waits in a queue and is sent in order (it was silently dropped before).
- **R3** A provider rejection shows one readable line with the provider and model, and never raw control or binary characters.
- **R4** A unit test reproduces the failure and passes with the fix.

Ruled out: Gemini chat (`cloud.mjs` preset, `stream.mjs`). The body is built once as an object, serialized with `JSON.stringify` and sent with `fetch`, which sets Content-Length itself. Batch voice (`transcribeOnline`) does the same.
