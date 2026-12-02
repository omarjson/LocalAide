# LocalAide 0.2.6 benchmarks

Measured on rebuild #7 (tag `v0.2.6` at `d8ae8e0`), Linux AppImage,
Dec 2, 2026. The demo path: fresh profile → catalog → engine install →
first chat with the Tiny model (`lfm2.5-350m-q4`, LFM2.5 350M Q4_K_M,
219 MB) → self-test.

## Hardware and method

| | |
|---|---|
| Machine | Linux VM, Ubuntu 24.04.5, x86_64, 4 CPUs, **7,934 MB RAM** (~935 MB free while the model is loaded — a tight machine, and the numbers show it) |
| Build | `LocalAide_0.2.6_amd64.AppImage` (128,190,968 B, sha256 `ac2e83e8…` verified against the release `SHA256SUMS.txt`; `AppRun.wrapped` is a valid ELF) |
| Model | `lfm2.5-350m-q4` (LFM2.5 350M, Q4_K_M), context 8,192 tokens |
| Engine | llama.cpp `b12359` (`llama-server`, downloaded on first use) |
| How | App launched under Xvfb from the extracted AppImage. The VM has no working GUI (system `libEGL.so.1` is missing, so the webview renders blank), so everything was driven over the sidecar HTTP API: `POST /invoke` + `GET /events` (SSE). GUI numbers are not measured here — the backend is. Model download speed is not measured (the tester was on mobile data). |

## Results

| What | Result |
|---|---|
| App startup (launch → sidecar `/health` OK) | **~7 s** |
| Catalog on a fresh profile | **v9, 48 models, built-in** — no download needed |
| Engine first install (download + extract) | **~4.6 s** (first `inference_load` 6.3 s total; load-only 1.7 s) |
| Model load (engine present) | **1.7 s** |
| First chat, time to first token | **4.2 s** first question (partial prompt cache); **0.1–0.4 s** on repeats (full cache) |
| First chat, generation speed | **25.6 tok/s median** (25.2 / 26.0 / 25.6 over 3 runs) |
| Self-test ("Check my setup") | **4/4 PASS in 0.5 s** (reply step 449 ms) |
| Memory while the model is loaded | Sidecar **~92 MB** RSS, `llama-server` **~315–354 MB** RSS |

## Chat detail (3 runs, same prompt)

Prompt: "Write about 250 words explaining how a refrigerator keeps food
cold, as a numbered list of steps." (~1,288 prompt tokens: system prompt +
tool schemas + message.)

| Run | TTFT | Total | Completion | Generation |
|---|---|---|---|---|
| 1 | 4.24 s | 10.82 s | 166 tokens | 25.2 tok/s |
| 2 | 0.35 s | 9.24 s | 231 tokens | 26.0 tok/s |
| 3 | 0.14 s | 7.14 s | 179 tokens | 25.6 tok/s |
| **Median** | **0.35 s** | **9.24 s** | **179 tokens** | **25.6 tok/s** |

Why TTFT varies: the first question only had 777 of 1,288 prompt tokens
cached, so ~511 tokens still needed evaluating; runs 2–3 had 1,284 cached
and started in under half a second. The honest cold number — the very
first chat on a cold engine — is prompt evaluation of 1,293 tokens in
9.3 s (139 tok/s), i.e. a ~9 s wait before the first token. After that,
the prompt cache makes repeat questions fast.

Two warm-up effects worth knowing:

- The first generation right after the model loads runs slower
  (11–16 tok/s on the first two generations measured) before settling at
  ~25–26 tok/s.
- Generation speed is steady once warm: 25.2–26.0 tok/s across all three
  runs, on 4 CPUs with less than 1 GB of free RAM.

## What this means on a normal machine

This VM is the worst case: 4 slow CPUs and almost no free RAM. On a
typical laptop (8+ GB free, 8 threads) the same Tiny model should answer
noticeably faster, and bigger models in the catalog (2B–9B) become
usable. The headline numbers to quote: **~7 s startup, ~5 s engine
install, ~26 tok/s generation, 4/4 self-test in half a second** — on a
4-CPU VM with 8 GB of RAM.
