---
inclusion: always
---

# LocalAide: Tech Stack

## Stack (verified against package.json, Cargo.toml, tauri.conf.json, ci.yml)

- **Shell:** Tauri 2 (`src-tauri/`, Rust edition 2021, `rust-version` 1.90). It ships in the release builds (CI runs `tauri build` with the `src-tauri/tauri.node.conf.json` overlay that bundles Node). Window config and CSP live in `src-tauri/tauri.conf.json`; `src-tauri/tauri.macos.conf.json` is merged on macOS (JSON merge patch, arrays replaced) and turns the native title bar on.
- **Backend:** Node ESM under `electron/` (no build step, SQLite via `node:sqlite`, Node 24 in CI and in the bundled runtime; `engines` in package.json says `>=24`). `electron/sidecar.mjs` runs as a local HTTP sidecar spawned by the Tauri shell. `electron/main.mjs` is a legacy/dev Electron shell (`pnpm start`, `pnpm dev:electron`), not shipped.
- **Frontend:** Svelte 5 with runes (`$state`, `$derived`), TypeScript, Tailwind CSS v4 (`@tailwindcss/vite`, `@import "tailwindcss"` in `src/main.css`), Vite. `@tauri-apps/api` specifiers resolve to `src/lib/platform/tauri.ts`.
- **Inference:** llama.cpp's `llama-server` run as a local child process on 127.0.0.1 (ADR-0007), plus opt-in OpenAI-compatible providers (`electron/services/cloud.mjs`). Local and cloud engines share the streaming code in `electron/services/stream.mjs`.
- **Storage:** SQLite for the library, JSON for config and threads, markdown for memory notes.
- **Package manager:** pnpm (`packageManager` in package.json).
- **Rust crates:** see `src-tauri/Cargo.toml`. Do not add crates for work the Node backend can do.

## Data locations

Everything sits under `~/.aiassistant/` (config, `models/`, `memory/`, `conversations/`, `index/`, `logs/`). The exact paths come from `electron/core/`; read it before documenting a new one.

## Commands (verified in package.json and Makefile)

- `pnpm dev`: Vite dev server. `npx tauri dev` runs the desktop shell.
- `pnpm build`: `tsc --noEmit && vite build`.
- `pnpm check`: `svelte-check` with `tsconfig.json`.
- `pnpm smoke`: `scripts/smoke-test.mjs` (checks `dist/`) and `scripts/smoke-sidecar.mjs`.
- `pnpm test:unit`: Node's test runner on `tests/unit/*.test.ts`.
- `cd src-tauri && cargo test --all-targets` and `cargo clippy --all-targets -- -D warnings`, as CI runs them.
- `make all` runs check, fmt, lint, test and smoke. `make release` builds installers locally (see `docs/release.md`).
- Some sandboxes lack cargo and Tauri. Then CI on the pull request is the Rust gate; never say Rust is verified unless it ran.

## Backend supervision and logs

- The Tauri shell health-checks the sidecar (`GET /health`) and restarts it with backoff (`spawn_supervisor` in `src-tauri/src/lib.rs`). State reaches the UI as the `localaide:backend-state` event; `backend_status` and `restart_backend` are native-only commands.
- The sidecar's stdout and stderr go to `~/.aiassistant/logs/sidecar.log`. Ask for it when a user reports the backend stopping.
- Every `spawn()` in `electron/` needs an `"error"` listener. An unhandled one is an uncaught exception.

## Conventions

- **Typed IPC only.** Every command has a typed client call in `src/lib/api/client.ts` and DTOs in `src/lib/api/bindings.ts`. `tests/unit` has tests that pin the IPC surface; keep them green.
- **No `any` in TypeScript.** Use `unknown` and `errorMessage()` for caught errors.
- **Never block the UI thread.** Slow work runs in the sidecar, async.
- **Sandbox every tool path.** Resolve tool paths through the workspace jail in `electron/services/tools.mjs`. Reject `..` and escaping symlinks.
- **Design audit.** Run the `web-design-guidelines` skill on edited Svelte files (see `design-audit.md`).
- **Links open outside the app.** Use `openInBrowser` (`src/lib/links.ts`); the backend opens http(s) links only.

## Verify before you claim

Before you say a feature works, check the code path end to end. Past doc claims that were wrong: hybrid vector search (once dead code, now wired), Ed25519 signing (never existed), a `security@localaide.dev` mailbox (the domain does not exist). Read the code, then trust it over the README.

## Lessons from 0.2.6 round 2

- **The packaged app ships only `electron/`.** Never read files outside it at runtime (`../../package.json` is missing there). Shared data such as the version lives in `electron/version.json`; `scripts/bump-version.mjs` keeps it in step.
- **Schema changes need a migration.** `CREATE TABLE IF NOT EXISTS` does not alter an existing table. Add columns in `migrate()` in `electron/core/db.mjs`. Audit and log writes must never throw into the feature they record.
- **Memory:** never use `os.freemem()` for "available" (it under-reports on macOS). Use `electron/services/memstat.mjs`.
- **ResizeObserver callbacks must not change layout directly.** Wrap them in `frameThrottle` (`src/lib/benignErrors.ts`).
- **Every failure the user can trigger needs a visible message** (a toast at least). A panel inside the composer can be clipped.

## Lessons from 0.2.6 round 3

- **Live transcription frames depend on the provider.** Deepgram and Soniox take binary PCM; Gemini Live takes only JSON text frames. Send audio through `sendLiveAudio` in `electron/services/voice.mjs`, never `ws.send(pcm)`.
- **Queue early audio, do not drop it.** Pushes before the socket opens (or before Gemini's `setupComplete`) wait in the session queue.
- **Show provider errors through `providerFailure`.** It names provider and model and strips control characters from the reason.
