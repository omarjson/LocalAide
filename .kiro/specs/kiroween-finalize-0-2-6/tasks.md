# Tasks: 0.2.6 finalize

Requirement ids refer to `requirements.md`.

## Verified in the sandbox (Node 22, no browser, no Rust toolchain)

`pnpm check` (0 errors), `pnpm build`, `pnpm test:unit` (272/272), `node scripts/smoke-test.mjs` pass after the last code change.

## Not verified

- **Rust.** Cargo and Tauri cannot be built here. The `native.rs` and `tauri.macos.conf.json` changes are checked only by reading and by a unit test on the config text. CI on the pull request is the Rust gate. The macOS window was not seen on a Mac.
- **Responsive layout.** The picker and provider card changes were reviewed in CSS only. No browser was available, so nothing was rendered at 800x560 or at narrow widths.
- **Session URL and pull request.** Added by the orchestrator.

## Open

- **(b) "server" provider with no models.** The root cause was not reproduced. The fix covers the most likely cause (a server saved without `/v1`). Also by design, offline mode hides all providers, including local ones.
- **(d) Settings setup provider display.** A best-effort pass added wrapping and width limits to `ProviderCard.svelte`. `ProviderForm.svelte` and `SettingsScreen.svelte` were read, not rendered. Treat it as partly done, to be confirmed in a browser.
- **(e) OpenCode item.** The link is hidden when its module is off. Whether the link and task hand-off work end to end was not run, since it needs a running `opencode serve`.

- [x] 1. Audit against the Web Interface Guidelines (`audit.md`) · `c4e953d`
- [x] 2. Native macOS title bar in the Tauri shell (R1) · `a72f47d`
- [x] 3. Picker height cap, provider models fallback, OpenCode link (R2, R3, R4.2) · `9f8d97c`
- [x] 4. Provider card wrapping (R4.1) and stray file cleanup (R5.1) · `5b6a33a`
- [x] 5. Spec, steering, hook, kiro-log and changelog (R5.2, R5.3)
