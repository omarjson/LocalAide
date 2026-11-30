---
inclusion: always
---

# LocalAide: Repo Structure

## Top level

- `src/`: Svelte 5 frontend.
- `src-tauri/`: the Tauri v2 shell that ships (Rust: `lib.rs`, `native.rs`, `main.rs`). It owns the window, menu and native dialogs and spawns the Node sidecar. `tauri.conf.json` is the base config; `tauri.macos.conf.json` is merged on macOS only (native title bar, `decorations: true`). `about.toml` and `about.hbs` drive the `cargo about` license file for releases.
- `electron/`: the Node ESM backend. `sidecar.mjs` is the entry the Tauri shell spawns (local HTTP sidecar); `ipc.mjs`, `core/`, `services/` and `share/` hold the IPC commands and services. `main.mjs`, `preload.cjs` and `electron-stub*.mjs` are the legacy/dev Electron shell (`pnpm start`, `pnpm dev:electron`); it is not what the release builds ship.
- `llama-server` is downloaded at runtime for the user's processor (`electron/services/engine.mjs`, ADR-0012 engine download).
- `docs/`: scope, backlog, ADRs, evidence, and `release.md` (how releases are built and signed).
- `scripts/`: smoke tests (`smoke-test.mjs`, `smoke-sidecar.mjs`), catalog tools (`verify-catalog.mjs`), `bump-version.mjs`, and `ci/` (`cargo-annotate.mjs` turns cargo failures into annotations; `check-versions.mjs` is the version gate; `fetch-node-binary.mjs` stages the bundled Node runtime; `changelog.mjs` and `release-notes.mjs` build release notes), and `gen-installer-art.mjs` (installer images from the logo).
- `tests/unit/`: frontend unit tests, run by Node's own test runner (`pnpm test:unit`).
- `public/`: files served as they are, including `theme-init.js`, which sets the theme before the first paint.
- `.github/`: workflows (`ci.yml`, `audit.yml`), `dependabot.yml`, issue templates.
- `.kiro/`: Kiro project files: `skills/` (design skills such as `impeccable`, `web-design-guidelines` and `ui-ux-pro-max`; the last is MIT, vendored from nextlevelbuilder/ui-ux-pro-max-skill; run `python3 .kiro/skills/ui-ux-pro-max/scripts/search.py "<query>" --domain ux`), this `steering/` folder (`catalog.md` loads only for catalog files, `design-audit.md` only for Svelte files), `specs/` (`engine-upgrade`, `kiroween-2026`, `kiroween-finalize-0-2-6`, `online-providers`, `polish-0-2-4`, `release-0.1.3` to `release-0.2`), `hooks/` (svelte-check, web-design-guidelines audit, Rust and catalog checks) and `settings/mcp.json` (Hugging Face MCP server).
- `PRIVACY.md`, `TERMS.md`: legal pages, bundled into the app and the installer.
- `src-tauri/installer/`: installer art (NSIS header and sidebar, DMG background, macOS icon source).
- `README.md`, `ARCHITECTURE.md`, `docs/scope.md`, `THIRD_PARTY_NOTICES.md`: product, design and license docs. They aim to match the code; if you find a mismatch, fix the doc and note it (see `tech.md` — verify before you claim).

## Frontend (`src/`)

- `main.ts`, `App.svelte`: entry point, global keyboard handling, screen routing, the shared message (toast).
- `main.css`: Tailwind v4 entry and the theme tokens.
- `screens/`: one file per screen. `ChatScreen`, `SearchScreen`, `MemoryScreen`, `SkillsScreen`, `ModelManagerScreen`, `SettingsScreen`, `SetupWizard`.
- `components/`: shared pieces. `Button`, `ChatInput`, `MessageBubble`, `ToolApprovalModal`, `ConfirmDialog`, `ErrorBanner`, `FocusTrap`, `Tabs`, `Settings*`, `Icon` (the single hand-rolled inline-SVG icon set), `Modal`, `MarkdownDoc` (renders shipped markdown without `{@html}`), `ModelPicker`, `EffortPicker`, `ThinkingBlock`, `ToolCallCard`, `AnswerText`, `McpSettings`, and others. `lib/chatParts.ts` builds an answer's thinking, tool and text parts from the stream (unit-tested).
- `lib/api/bindings.ts`: typed DTOs for the IPC commands.
- `lib/api/client.ts`: the typed IPC client and `errorMessage`. Screens call the backend through it.
- `lib/actions/popover.ts`: the shared menu behaviour (Escape, outside click, arrow keys, focus return).
- `lib/dev.svelte.ts` (developer mode, flags and modules), `lib/requestLog.svelte.ts`, `lib/chatModes.ts`, `lib/api/errors.ts` (`errorMessage`, Node-testable).
- `lib/legal.svelte.ts` (the bundled Privacy Policy, Terms and notices, and the shared open request), `lib/nav.svelte.ts` (palette requests into Settings), `lib/markdown.ts`.
- `lib/toast.svelte.ts`, `lib/links.ts` (open links in the browser), `lib/theme.ts`, `lib/format.ts`, `lib/motion.ts`.

Put new Svelte screens in `src/screens/`, reusable UI in `src/components/`, and every backend call through `src/lib/api/client.ts`.

## Backend

- `electron/sidecar.mjs`: starts the Node backend as a local HTTP sidecar. The Tauri shell spawns it with a bundled Node runtime; the renderer reaches it through the Tauri-compatible client in `src/lib/platform/`.
- `electron/ipc.mjs`: registers the IPC commands. `electron/core/`: shared helpers (paths, config, state). `electron/share/`: the share server.
- `electron/services/`: one module per area, for example `chat`, `stream`, `tools` and `toolSpecs`, `cloud` (providers and their `/models` lists), `models`, `download`, `engine`, `library`, `indexer`, `embedding`, `rerank`, `memory`, `skills`, `mcp`, `websearch`, `backup`, `share`, `voice`, `opencode` (link to a user-run `opencode serve`), `updates`, `usage`, `goal`, `automations`.
- `src-tauri/src/`: `lib.rs` (setup, sidecar spawn, commands), `native.rs` (windows, pop-outs, dialogs, menu), `main.rs`. Keep the shell thin; new features go in `electron/services/`.
- Window chrome: `tauri.conf.json` sets `decorations: false` and the in-app `TitleBar.svelte` draws the bar; on macOS `tauri.macos.conf.json` and the window builders in `native.rs` keep the native title bar instead.

## Tests

- `tests/unit/`: frontend and backend-service unit tests, run by Node's test runner (`pnpm test:unit`). Rust unit tests sit in `#[cfg(test)]` modules in `src-tauri/src`.
- `cd src-tauri && cargo test --all-targets` runs the Rust tests. CI runs them on Ubuntu and Windows.

## Placement rules

- Add a new backend feature as a service in `electron/services/`, register its command in `electron/ipc.mjs`, add the typed client call in `src/lib/api/client.ts` and DTOs in `src/lib/api/bindings.ts`.
- Keep UI controls wired end to end. Do not add a button without its command and handler.
- New tool actions go through `WorkspaceJail` and the approval flow, and get an audit row.
- Keep decisions in `docs/adr/`. Keep evidence in `docs/evidence/`.
