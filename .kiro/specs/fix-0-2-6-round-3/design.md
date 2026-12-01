# Design: round 3

Root cause: `livePush` in `electron/services/voice.mjs` called `ws.send(pcm)` for every provider. Deepgram and Soniox take binary PCM, but Gemini's Live API (BidiGenerateContent) accepts only JSON text frames. Google parsed the binary bytes as JSON and stopped at once, which gives "Parsing terminated before end of input" and the garbled bytes in the reason. `sendLiveAudio` already had the right wrapping but only ran for the audio flushed after setup.

Fix: `liveStart` owns a `push(pcm)` that counts bytes, queues until the socket is open and ready, and always sends through `sendLiveAudio`. `livePush` calls it. `readableReason` and `providerFailure` strip control characters, read JSON error messages and name provider and model. They apply to live closes and errors and to batch HTTP errors.

Test: `tests/unit/gemini-live-payload.test.ts` with a fake WebSocket.
