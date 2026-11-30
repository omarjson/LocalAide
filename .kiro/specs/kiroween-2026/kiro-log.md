# How Kiro shaped LocalAide

A running log of spec-driven work. Each entry names the change and the Kiro artifact that drove it.

## 2026-11-13 — Honesty audit drives the whole cycle

- **Kiro artifact:** `.kiro/specs/kiroween-2026/plan.md` §3, fed by `docs/evidence/audit-2026-11-13.md`.
- **What changed:** the audit's false claims became the fix backlog. Commits `07ed24c` (catalog: 36 verified models with licenses and presets) and `aa5daf6` (folder indexing fix; honest search; design pass and icons) came straight from the audit truth table.

## 2026-11-13 — Engine upgrade to a llama-server sidecar

- **Kiro artifact:** `.kiro/specs/engine-upgrade/tasks.md` (phases, DONE/TODO per item).
- **What changed:** commit `ea9ed68` deleted the vendored 2023 in-process engine and moved chat to a `llama-server` sidecar; `1596e83` formatted the result. ADR-0007 records the decision.

## 2026-11-13 — Docs truth pass

- **Kiro artifact:** plan §4 audit item 6 ("README, scope and ARCHITECTURE contain the false claims listed in the audit").
- **What changed:** README, ARCHITECTURE, docs/scope.md, SECURITY.md and docs/evidence/scorecard.md were rewritten so every claim matches the code: no more Ed25519/"signed manifest" wording, no invented search benchmark, chunk sizes corrected to 1500/250, keyboard matrix corrected to the real ⌘1–⌘5 mapping, audit log described as clearable, and the inflated rubric scores replaced with the CI gate list. The scorecard's evidence links now point into the repository instead of a local `file:///Users/omar/...` path.

## 2026-11-13 — Online mode built from the plan decision

- **Kiro artifact:** plan §0 decision ("online mode: build it in") and §4 track E.
- **What changed:** `RouterEngine` routes between the local sidecar and a new `RemoteEngine`; both sit behind the existing `InferenceEngine` trait, so the chat path, context budget, RAG citations, and cancellation work unchanged in either mode. Providers are managed by four new commands and a Settings panel (add/edit/delete/toggle) with an explicit privacy note; the chat header shows a cloud badge whenever cloud mode is active. Base URLs must be HTTPS unless they point at the user's own machine, and the API key is stored only in the local config file, masked in the UI. Docs (README, scope, ARCHITECTURE, SECURITY) were updated in the same pass so the "local by default" claim stays true.

## 2026-11-13 — Verification round 2 (ZCode session)

- **Kiro artifact:** plan §7 tracks A–E and this log as the evidence trail.
- **What changed:** a cloud-feature code review found 14 issues; the HIGH one (cloud SSE silently swallowing mid-stream errors and clean-close truncation) plus 10 actionable items were fixed in commit `afede44` (error surfacing, seen_done check, SSE data: tolerance, 60s idle-read timeout, RemoteTarget no longer Debug, startup fallback to local when provider invalid, corrupt-config fail-loud, delete-active-provider disables cloud mode, duplicate provider rejection, save-before-apply ordering, Settings autosave race removed, ChatScreen cloud-mode empty-state honesty). A repo staleness audit confirmed `vendor/llama_cpp_rs` unreferenced and flagged the Dev Config screen and stale docs for the fixes that landed afterward. The Kiro `npm run check` hook landed in `.kiro/hooks/svelte-check-on-edit.kiro.hook` (plan track D).
- **CI:** quality gate green on `118e4a5` (fmt, clippy, cargo test including cloud tests, svelte-check, build, smoke) with Windows and Linux llama-server sidecar builds green. macOS sidecar builds were cancelled twice by operator decision (macOS runners bill 10x on the free plan) — macOS/package bundling remains intentionally unverified, never failed.

## 2026-11-13 — Merge and final docs coherence pass

- **Kiro artifact:** this spec (plan Status), the steering docs, and `.kiro/specs/engine-upgrade/tasks.md`.
- **What changed:** `kiroween/engine-and-design` merged into `main` as commit `bb0d0aa` and the branch deleted; `main` is the branch of record. A final documentation coherence pass aligned README, ARCHITECTURE, SECURITY, scope, backlog, ADRs, evidence files, and the steering docs into one voice with no contradictions; the CHANGELOG folded `[Unreleased]` into a 0.1.0 section dated 2026-11-13 and recorded that the `v0.0.1` release and its tag were deleted the same day as superseded.

## 2026-11-13 — Open-gap round (after the polish round)

- **Kiro artifact:** this entry; `docs/evidence/project-map.html` feature board updated to match.
- **What changed:** watch stop (`index_watch_stop` drops the notify watcher, disconnecting the debouncer channel and ending the thread — the Search chip is now a stop button); preset cancel (`model_preset_cancel` sets every per-model job's cancel flag, with Cancel controls in the wizard and Models screen; cancelled installs are shown as cancelled, not failed); the previously-unwired `ToolApprovalModal` is now reachable — the Chat tool panel gained a write_file mode, a write that requires approval opens the modal, and Allow Once / Allow for Session (session token) / Deny all execute against the jail and write audit rows; Settings shows the app version (Tauri `getVersion`); Search can index a single file, not just folders.

## Decisions recorded (2026-11-13)

- Kiroween category: **Costume Contest** (changed to **Frankenstein** on 2026-11-15; see the entry at the end).
- Online mode: **build it in** as opt-in (plan §0).
- Speech: **defer** (plan §0, engine-upgrade Phase 5).

## 2026-11-14 — Inline markdown, lightbox, and the clippy gate made real

- **Kiro artifact:** this entry; `docs/evidence/project-map.html` board updated.
- **What changed:** chat bubbles render inline markdown (inline code, bold, italic, bare links) via a token pass through `{#each}` — never `{@html}` — so the strict CSP holds by construction. Image attachments open in a fullscreen lightbox (Esc/backdrop closes).
- **The clippy gate is now real:** `#![allow(clippy::all, unused)]` removed from `lib.rs`. The first unshielded clippy run reported 38 findings (6 unused imports; a dead method and struct field orphaned by the dead-code rounds; 18 collapsible-if converted to Rust 2024 let-chains; 3 missing `Default` impls; `sort_by_key`; `div_ceil`; `matches!`; `as_chunks`) plus 3 svelte a11y warnings on the lightbox dialog. All fixed across `0c85b7f`, `8c66e14`, `65bda98`.
- **CI:** Quality Gate GREEN on `65bda98` with `clippy -D warnings` earned, not suppressed. Windows + Linux sidecar builds green; macOS cancelled again by operator decision.

## 2026-11-14 — Modernization round: late-2026 currency, catalog v7, real retrieval, skills

- **Kiro artifact:** this entry; the six-track modernization plan approved by the operator; CHANGELOG [Unreleased].
- **Currency pass:** Node 24 (runners dropped Node 20 in September), actions v5, Vite 8, vite-plugin-svelte 7, vite-plugin-checker 1.0, TypeScript 5.9.3 (5.10/5.11 do not exist — pinned from the live registry), notify 8, llama.cpp sidecar v1.0.0, dead devDeps removed. Platform builds gated behind tags/`[build-all]` so routine pushes stop burning 10× macOS minutes.
- **Catalog v7:** six additions from live HF metadata (gpt-oss-20b MXFP4, DeepSeek-R1-0528-Qwen3-8B, Mistral Small 3.2, Llama 3.2 3B, Phi-4-mini, BGE-M3) — every one of the 42 pins re-verified against the Hugging Face API, and a permanent `catalog-pins` CI job now keeps them honest. Companion (mmproj) files finally download with their model — vision via the catalog was broken until now.
- **The dead hybrid search is alive:** the audit found `SearchMode::Semantic/Hybrid`, cosine + RRF, and a `chunks.embedding` column all shipped but unwired, with `embedding_status` admitting "not-wired". A local embedding engine (second `llama-server --embedding` instance, spawn pattern shared with the chat sidecar) now vectorizes chunks at ingest, backfills old ones, embeds queries for Search/Memory/chat RAG, and reports truthfully. Reranker second-stage is the planned follow-up.
- **Skills + honest adaptation:** markdown skill files with a slash-menu in chat and a full editor screen; persisted chat prefs (prompt/temperature/persona/context); a local usage counter suggests saving prompts you keep re-typing. No profiles, no network, no fake learning claims.
- **Diagnostics:** Settings → Diagnostics tab (subsystem health, llama-server log tail, display-only update check); a11y fix for the lightbox image that newer svelte-check flags as an error.
- **Deferred:** light theme (needs visual verification — no local Node toolchain), cloud backup (needs operator app registrations), reranker second stage.
- **CI:** gate cycles during this round were diagnosed through check-run annotations (svelte-check output, npm ERESOLVE logs); the diagnostics emitters stay in ci.yml as permanent failure reporting. The gate surfaced 10+ rustfmt diffs from the round's new code — applied via a temporary ubuntu-only fmt workflow (same push-to-branch trick as the lockfile) rather than hand-transcribed diffs — and then 7 real clippy/compile findings (missing trait import, u64/usize mismatch, deprecated `Nonce::from_slice` in aes-gcm 0.11, a test fixture behind the new field, a missing `mut`). Full job logs are readable with the stored git credential, which beats annotation caps.

## 2026-11-14 — Community models: dynamic HF browser + chat model picker

- The operator asked for a dynamic model selector fed by Hugging Face so people can use whatever model they like. Planned via plan mode with two operator decisions: the picker also lives in the chat header, and the browser is always visible (no settings gate).
- Backend: a community registry (`custom-models.json`) reuses the `CatalogEntry` shape so downloads, verification, deletion, and context all run through the existing paths; an `HfClient` (search + repo tree, 2 MB cap, strict repo-id validation, gated → `HF_GATED`) feeds a Models-screen browser; `inference_load` and the startup auto-load now resolve through the filesystem (catalog or community entry, honoring split-GGUF `dest`), fixing a latent trap where freshly downloaded models could not be loaded manually.
- Trust model (ADR-0010): downloads are pinned to the SHA-256 the hub serves for the file; weights and licenses are NOT vetted — the UI says so, shows the license tag, and badges community models everywhere. No hub credentials are stored; gated repos error clearly.
- Frontend: an "Add & download" flow reuses the Channel progress pattern; model rows gain a Community badge; the chat header gains a picker over installed models.

## 2026-11-14 — Catalog v8: the operator rejected the v7 additions as outdated

- The v7 additions filled missing families with old generations (Llama 3.2 Sep 2024, Phi-4-mini Feb 2025, DeepSeek-R1-0528 May 2025, Mistral Small 3.2 Jun 2025, gpt-oss Aug 2025, BGE-M3 Jan 2024). The operator reviewed and rejected them; late-2026 research found newer, superior models in every role.
- v8 replaces all six: Spark-X2.6 4B/1.7B (Oct 2026, on-device agent models, Apache-2.0), GLM-5.3 Flash (Aug 2026, 320B-A18B MoE, vision, MIT), Mistral Small 4 (Mar 2026, 119B MoE, native MXFP4, vision, Apache-2.0), and Nomic Embed v2 MoE (official llama.cpp quantization). DeepSeek's V4.1-Flash was rejected on size — its smallest quant is 217 GB — and no small V4-family distill exists; Qwen3-VL-Embedding was rejected pending llama.cpp embedding-support verification.
- Split-GGUF support: the catalog entry gained an optional primary `dest` override plus shard companions, so llama.cpp's `-00001-of-000NN` shard naming survives download and the engine loads all shards; the ModelInfo vision flag now requires an actual mmproj companion (shard companions are not vision); `verify-catalog.mjs` verifies shard totals against the hub.
- The catalog generator now lives in the repo (`scripts/gen-catalog.ps1`): it parses catalog.rs into models.json and recomputes the integrity digest, replacing the session-local script from the v7 round.

## 2026-11-14 — Model catalog refresh (ADR-0008)

- **Kiro artifact:** the open-gap list this log tracks; ADR-0008 records the trust model.
- **What changed:** the Models screen can now refresh the catalog without an app update. The manifest lives at a pinned URL in this repository (`catalog/models.json`, generated from `default_manifest()` and kept identical by a CI parity test). A refresh is explicit, streamed under a 512 KB cap, verified against the integrity digest, structurally validated (known kinds, unique ids, hex SHA-256 pins, HTTPS-only URLs, bounded counts), and rejected if older than the active version. Accepted manifests persist to `catalog-cache.json` (atomic temp+rename) and load at startup; Reset restores the built-in list. New commands: `model_catalog_status`, `model_catalog_refresh`, `model_catalog_reset`. The Models screen shows catalog version/source with Refresh and Reset controls, and model cards now carry their real kind (chat/code/embedding/reranker) instead of a hardcoded "LLM" label.
- **CI:** Quality Gate GREEN on `2684235` — first CI run of `cargo test` with the parity test proving `catalog/models.json` ≡ `default_manifest()`. Getting there surfaced two compile-time failures (a `Result<CatalogManifest>` vs `Arc<CatalogManifest>` signature mismatch and a contract-test fixture missing `ModelInfo.kind`); a diagnostics branch plus check-run annotations made CI compile errors readable without admin log access, then the scaffolding was removed once green.

## 2026-11-14 — Reranker second stage shipped

- **Kiro artifact:** closes the "Reranker second stage" open gap (previously an explicit non-goal in scope.md).
- **What changed:** a third `llama-server --rerank` sidecar (`services/library/rerank.rs`, mirroring `EmbeddingEngine`) serves `/v1/rerank` for the installed reranker model — the catalog's Qwen3 Reranker 0.6B pin, or a community reranker. When the engine is running, `LibraryService::search` re-orders the top 20 fused candidates by true query-document relevance (`reorder` keeps unscored docs at the tail); a rerank failure logs a warning and keeps the fused order instead of failing the search. Because the stage lives in the service, the Search screen, memory search, and chat RAG all get re-ranked results. Search screen has a start/stop reranker chip; diagnostics shows the reranker row. Both engine resolvers now read `all_entries()`, so community embedding/reranker models resolve too.
- **Skipped deliberately:** reranking the chat RAG recall's own candidate query (memory notes corpus — rerankers are trained on passage pairs, not notes), HTTP-level mock tests for the rerank endpoint.

## 2026-11-14 — Platform bundling verified end to end (macOS proven for the first time)

- **Kiro artifact:** closes "macOS/package bundling in CI" from the open list — README status line, scope.md Tier 1, and the project map flipped from "unverified" to "CI-verified".
- **Operator correction:** the macOS cancellations rested on a wrong premise — standard GitHub runners are **free for public repositories**, macOS included (no 10× billed minutes). Omar flagged it; the docs rationale was corrected and the bundling verification dispatched via a `[build-all]` push.
- **What happened:** the first dispatch (04eb942) died oddly — both macOS sidecar legs cancelled one second after start with zero logs, then the whole run was cancelled mid-compile; a re-run reproduced the instant macOS cancellation while Windows/Linux completed, ruling out operator action. The check-run annotation carried the real cause: **"The configuration 'macos-14-arm64-us-default' is not supported"** — the `macos-14` runner label is retired. Moving the sidecar matrix to `macos-latest` (`e81a99b`) fixed it: all four sidecars (macOS aarch64, macOS x86_64 cross-compiled, Windows, Linux) and all four bundle stages went green, producing real `.dmg`/`.msi`/`.deb`/`.AppImage` artifacts. Publish-release was correctly skipped (tag-gated).
- **Still honest:** the installers have not been executed on real machines — CI proves they build, not that they install. That stays as the demo-run open item.
- **Lesson:** a job that "completes: cancelled" one second after start with no logs is a queue-time rejection — read the check-run **annotations**, not the job log.

## Still open

- A real-model chat and demo run on each platform (plan §8 test list, `demo-checklist.md`).
- macOS/package bundling in CI (see the status line in README.md). Platform builds are now gated to release tags, manual dispatch, or `[build-all]` commits — they no longer run on every push.
- Image input exercised against a real vision model end to end (companions now download with the model, so this is testable for the first time).
- Light theme (needs visual verification, which requires a local Node toolchain).
- Cloud backup providers (OneDrive/Drive need operator app registrations; local-folder backups shipped with ADR-0009).
- Binary code signing / notarization (ADR-0005).

## 2026-11-14 — First release v0.1.0 + web search, presets, light theme, wizard community step

- **Kiro artifact:** the operator's batch: release tag, light theme, border contrast, wizard community integration, HTTP-level mock tests, keyless-first web search with API keys, 9Router provider presets, local-only backup confirmation. The stale local `v0.0.1` tag was deleted; the changelog folded into a real `[0.1.0] - 2026-11-14` section and tagged.
- **Release:** tag `v0.1.0` pushed at `1db1720` — the first published GitHub Release, attaching CI-built installers for macOS (Apple Silicon + Intel), Windows, and Linux. All version fields already read 0.1.0.
- **Web search (ADR-0011):** `services/websearch/` + Search screen "Web" mode + Settings key slots. Keyless: DuckDuckGo lite (parser accepts current `result-link`/`result-snippet` classes and the legacy `result__a` names), Wikipedia REST search, Jina Reader (JSON mode). Keyed: Exa (`x-api-key`, `/search` + `contents.text`), Firecrawl (`Bearer`, `/v2/search` + `/v2/scrape`). Errors map 429 → `WEB_RATE_LIMITED`, 401/403 → `WEB_AUTH_FAILED`, missing key → `WEB_NO_KEY`. 2 MB response cap; loopback HTTP tests per provider (request path, headers, status mapping, cap).
- **Provider presets:** `cloud_provider_presets` command ships the 9Router-derived list (LLM7, Synthetic, api.airforce, Groq, Cerebras, NVIDIA NIM, OpenRouter, Chutes, Mistral, local Ollama); loopback HTTP providers may save without a key.
- **Light theme + contrast:** semantic tokens `on-ember` and `edge` introduced; 27 `text-ink-950` and ~230 `border-ink-800/700` usages mechanically swapped; light ramp inverts the ink scale and darkens ember/emerald/rose/amber text roles; theme persisted via `settings_theme`/`settings_set_theme` and applied on boot. Border a11y row flipped to PASS at token level (3.35:1 dark / 3.58:1 light).
- **Wizard:** the preset step gained a collapsible Hugging Face community browser (search → repo → file → install through the hash-verified pipeline; Cancel hits the community job).
- **Backup:** restore path verified end to end (command + passphrase + config flag + report); stance documented as local-only portable archive — the OneDrive/Drive OAuth open item is closed by decision ("user uploads wherever they want").

## 2026-11-19 — 0.1.4: tools the model chooses, thinking, model picker, MCP

- **Kiro artifact:** `.kiro/specs/release-0.1.4/plan.md` (request-to-code table) and `docs/adr/0012-chat-tools-and-mcp.md`; steering files updated with the new modules and network uses.
- **What changed:** a tool loop replaced the "search every message" Web switch; thinking streams into collapsible blocks; one picker lists local models and every enabled provider with capability icons and an effort control; files attach and drop; an MCP client (stdio and Streamable HTTP) with Settings, presets and config import.
- **How Kiro worked:** Kiro Web in Vibe mode. With no WebKitGTK in the sandbox, it checked the Rust crate by stubbing pkg-config files, ran the new pure modules' tests in a separate crate, and used the Playwright power against a fake Tauri backend to screenshot the chat, picker, tools menu, inline approval and Settings. The impeccable craft floor caught two rule breaks (a thick coloured left border on citations and gradient text in the thinking shimmer); both were fixed.

## 2026-11-15 — Submission readiness: eligibility, category, more Kiro

- **Kiro artifact:** a judge-style review of the repo, run in a Kiro Web session, which flagged three risks: eligibility, category fit, and thin Kiro use. This entry records the response.
- **Eligibility:** `eligibility.md` lays out what the first commit (`890c38c`, Oct 30 06:58 PDT) contained, measures what survives (700 of 23,047 app source lines by `git blame -w -M -C`), lists the features built in the window with commit hashes, and drafts a note to the organizers. The history stays untouched.
- **Category:** changed from Costume Contest to **Frankenstein** (plan §0). The shipped UI is deliberately calm, so it would score low on "haunting"; the stitched architecture is the real story.
- **Spec:** `.kiro/specs/online-providers/` adds a full requirements (EARS) → design → tasks set for online mode. It was written from the shipped code, says so at the top, and maps every criterion to code and commits. Tasks 8 to 10 (RemoteEngine HTTP tests, OS keychain, router tests) are open and are the next spec-first work.
- **Hooks:** `.kiro/hooks/rust-and-catalog-checks.json` (current v1 hook format) runs clippy with `-D warnings` when Rust code or `Cargo.toml` is saved, and the catalog parity test plus the Hugging Face pin check when the catalog is saved.
- **MCP:** `.kiro/settings/mcp.json` connects the official Hugging Face MCP server. A new conditional steering file, `.kiro/steering/catalog.md` (`inclusion: fileMatch`), loads only for catalog work and tells the agent to use that server for model research, and the hook and CI for pins.
- **Not yet verified:** the new hooks and the MCP connection have not been run. The review session's sandbox blocks huggingface.co and has no Rust 1.100.0 toolchain. Check both in the Kiro IDE before recording the demo.

## 2026-11-22 — Post-submission hardening batch (Hermes, not Kiro)

- **Transparency:** this batch was implemented by Hermes Agent at the operator's request. It is recorded here so the log distinguishes Kiro-driven work from other tool-driven work; no Kiro session is claimed for it.
- **Window chrome:** the title bar and chat-tab strip became one 40px row; macOS uses an overlay title bar with native traffic lights, Windows/Linux keep custom controls. Covered by `tests/unit/window-chrome.test.ts`.
- **Diagnostics:** `system_health` now returns uptime, resident memory and local log/database sizes. Backend calls are measured in memory at all times and a redacted, review-first report can be copied from Settings → About. Pure helpers covered by `tests/unit/diagnostics.test.ts`.
- **Watcher:** `src-tauri/tests/library_watch_test.rs` proves 500ms debouncing, ignore rules and removal forwarding without touching SQLite.
- **Online providers:** `services/secrets.rs` moves API keys to the OS keychain and leaves only `keyring:` markers in config.json, with a deliberate owner-only-file fallback when no native store exists. Loopback HTTP tests for `RemoteEngine` and router mode switching close tasks 8–10 of the online-providers spec.
- **Evidence:** `tests/unit/contrast.test.ts` recomputes WCAG ratios from the shipped CSS tokens for both themes; `tests/unit/readme-links.test.ts` fails on broken README links. The a11y evidence table now carries the current palette numbers. The on-screen re-measure remains open and is not claimed as done.

## 2026-11-23 — Stream depth, Batch 1, heat fix (Hermes, not Kiro)

- **Transparency:** this batch was implemented by Hermes Agent at the operator's request. It is recorded here so the log distinguishes Kiro-driven work from other tool-driven work; no Kiro session is claimed for it.
- **Stream depth (A/B/C):** tab cap, session picker, policy/fusion UI, local notifications, follow-up streams, MCP PKCE OAuth sign-in end to end, and a bounded autonomous goal runner with a pure planner (`03cb66b`, `48cdac2`, `9d7597b`, `c085166`, `8fbbdf2`, `7dd646f`, `b91bb5a`).
- **Batch 1 dev feedback (`1468aa0`):** send-button resend, durable setup flag, title-bar rewrite, steer fix, Kilo shown once, queue edit/reorder, update chip opens the changelog modal.
- **Heat fix (`72cd722`):** the pulsing SVG logo eye was redrawing the whole page every frame on WebKit's main thread — the operator's Mac idled at 95 °C. The logo now pulses once on launch and stays still; the floating empty-state icon and header blur are gone. A 0.2.2 macOS build went to the operator; the re-measure is still open and is not claimed as done.
- **Sharing and release prep:** pairing token and LAN option in share settings (`6ea7b9f`); next version corrected to 0.2.2 (`767d7cc`).

## 2026-11-24 — Feedback batches, inspiration NOW items, title bar, refactoring, 0.2.3 (Hermes, not Kiro)

- **Transparency:** implemented by Hermes Agent (sub-agent tracks) at the operator's request; no Kiro session is claimed for it.
- **Feedback batches (`f35a324`, `1dff694`):** sources under finished answers, tab-title fix, stop/resume, manual compact, visible steer notes, autoscroll, skins removed, OpenRouter pricing, settings scroll reset, answer-stats switch, context cache-hit fallback, subagent token totals, read-only subagent side view.
- **Inspiration NOW items:** provider failover N1 and no stall timeout for local models N2 (`57dcade`); Batch A N6/N7/N12–N18 (`b4ca5bc`); Batch B N4/N5/N8–N11 (`5c2c191`). N11 compact-prompt toggle defaults OFF; N10 per-target retry cap stays 3, not 5.
- **A2UI gaps G1/G2 (`84282b2`):** full regex safety rules, error paths, contact-form fixture.
- **Title bar (`bb70956`, `3febfd4`):** no logo tile in the macOS title bar; tabs are flat pills with one divider under the tab row.
- **Refactoring (`54e4eff`, fix `db00155`):** ChatScreen split into ChatHeader/ChatEmptyState/ChatComposer plus `chatRun.svelte.ts`; message list virtualized (`@tanstack/svelte-virtual`); Rust agent split into seven modules; title generation retries once; `scripts/bump-version.mjs`; render-based window-chrome tests. 203 unit tests pass; CI green on dev.
- **Release:** version bumped to 0.2.3 (`1053aa2`); 0.2.3 published from main.
- **Git push:** the operator created a fine-grained PAT (Contents read/write, all repos); real `git push` verified working with a dry-run. The API push scripts are now the fallback.
- **CI red fixes through the day:** `695e9d0`, `d3e03ea`, `de9d560`, `e2cab86`.

## 2026-11-24 — 0.2.4 polish: setup, approvals, splits (Kiro, Vibe mode in Kiro Web)

- **Kiro artifact:** spec first. `.kiro/specs/polish-0-2-4/` (requirements in EARS → design → tasks) was written and committed (`49bc766`) before any code, in the shape of `online-providers/`. Each task in `tasks.md` now carries its commit. Steering (`structure.md`, `library-search.md`) was updated for the moved files.
- **Approvals show the mode (`390b053`):** the chat's inline approval prompt, the file-change dialog and the plan card show a mode chip ("Autonomous mode", "Plan mode"). The labels come from one list, now in `src/lib/chatModes.ts`, which the permission menu also reads. Approve and deny calls are unchanged.
- **Timers (`390b053`):** `config.json` gains `plan_auto_accept_secs` (default 0, Off) and `terminal_approval_secs` (default 60; 0 waits), clamped to 600 s by `settings_set_approval_timers`. The plan card can count down and build the plan at zero, pausing while the user types. A terminal request counts down ("Runs in 0:42 unless you choose Don't run.") and runs through the same `decideTool("allow")` the Run button sends. Both pause while the chat is off screen or the window is hidden. The 60 s terminal default is the operator's call; the trade-off is written down in the design.
- **Mode switch (`390b053`):** Settings → Tools and MCP → Agent and approvals switches Plan mode and Autonomous mode for every open chat through the same saved state as the chat box's permission icon.
- **Setup (`cc946a1`):** the patched ghost leads the flow; Tiny is the one recommended path; fit in words instead of RAM figures; other sizes, online providers and community models behind one "More options"; a download moment and a done moment. Presentation and copy only: a unit test lists every setup call (probe, presets, downloads, community install, activate, cancel, theme) and the step machine. The Stitch MCP server is not available in Kiro Web, so the Stitch `taste-design` checklist was applied by hand and recorded in the design.
- **Splits (`7cb8d4d`, `879ac28`, `8c6b18a`, `4e4e47e`):** `ChatSettingsSheet.svelte`, `ChatSearchBar.svelte` and `PlanReadyCard.svelte` out of the chat screen (2,426 → 2,299 lines); `WebSearchSettings.svelte` out of Settings (1,436 → 1,335); `config.rs` → `config/mod.rs` + `config/permissions.rs`; `agent/tools.rs` → `agent/tools/mod.rs` + `agent/tools/specs.rs`. Tests that read moved code moved with it. This is for maintainability. It does not make the app faster; the runtime win came from message virtualization in 0.2.3.
- **Fixes found while verifying:** a missing space in the countdown text (`cc946a1`), and a type import that `svelte-check` accepted but the `tsc` step of `npm run build` rejected (`0cc22a7`). Preview harness: `?setup` and `?run` scenarios and persisted timers (`390b053`, `b44e568`).
- **How Kiro worked:** Kiro Web has no WebKitGTK and no Rust 1.100.0, so Rust was checked with `cargo check`, `clippy -D warnings` and `fmt` on 1.91.1 against stub pkg-config files; `cargo test` cannot link here and is left to CI. No dev server could run, so the Playwright power loaded a static build of `preview.html` through request routing and drove it: setup in both themes, a 30 s terminal countdown that ran the command by itself, a plan countdown that paused while typing and then built, the Settings mode switch, and the moved sheet and search bar. 215 of 215 unit tests pass (12 new).
- **Not done / open:** the in-app updater was out of scope and not tested. Not verified inside the real Tauri window or on the pinned 1.100.0 toolchain (CI covers the toolchain). A countdown restarts from full if its message is scrolled out of the virtualized list and back, which only ever gives more time. Pushed to `dev` only; no tag, no release, no `main`.


## 2026-11-29 — 0.2.6 finalize for Kiroween (Kiro)

- **Kiro artifact:** `.kiro/specs/kiroween-finalize-0-2-6/` (requirements in EARS, design, tasks, and the web interface audit).
- **Audit (`c4e953d`):** the `web-design-guidelines` rules were applied to every Svelte file, `main.css` and `index.html`: labels, `theme-color`, touch and overscroll, ellipsis, and a runtime form-hygiene helper.
- **macOS title bar (`a72f47d`):** the earlier fix touched only the legacy Electron shell. The shipped Tauri window had `decorations: false`; `tauri.macos.conf.json` and `native.rs` now keep the native bar on macOS.
- **Picker, provider models, OpenCode (`9f8d97c`):** height cap with inner scroll, a `/v1/models` fallback, and the OpenCode link hidden when its module is off. The cause of the "server" provider showing no models was not reproduced.
- **Cleanup and cards (`5b6a33a`):** stray `cmdlist.txt`, `scripts/extract-commands.mjs` and an empty `LocalAide` gitlink removed; long text in provider cards wraps.
- **Steering and hook:** `structure.md` and `tech.md` corrected to the Tauri plus Node sidecar tree; new `design-audit.md` steering and a web-design-guidelines hook on Svelte edits.
- **Not verified:** Rust (no toolchain here, CI is the gate), any rendered layout (no browser), the macOS window on a real Mac. No push, tag or release.

## 2026-11-29 — 0.2.6 bug-fix round: paste and sidecar resilience

- **Kiro artifact:** `.kiro/specs/fix-0-2-6-paste-and-sidecar/` (requirements, design, tasks).
- **What changed:** an Edit menu so Cmd+V works in the Tauri shell; process-level fault handlers and spawn `error` listeners in the sidecar; a Rust supervisor that health-checks and restarts the sidecar, a `localaide:backend-state` event with a Restart backend banner, and a `sidecar.log` in the app data folder; the sidecar smoke test now injects faults and checks the restart contract. Rust was not compiled in the session; CI on the pull request is the gate.
