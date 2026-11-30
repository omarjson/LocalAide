# Design: 0.2.6 paste and sidecar resilience

## Bug 1: paste

`build_app_menu` had LocalAide, File, View, Window and Help, no Edit. On macOS the webview gets Cmd+C/V/X/A/Z only through the predefined items of an Edit menu. The fix adds the submenu between File and View with Tauri's `SubmenuBuilder` `undo/redo/cut/copy/paste/select_all`. Undo and Redo are unsupported on Windows and Linux, so they are macOS-only. Frontend audit: `shortcuts.ts` has no clipboard binding, and `ChatInput`'s `onpaste` only calls `preventDefault` when the clipboard holds an image file.

## Bug 2: root cause

The exact crash on the user's Mac was not reproduced, because there is no Mac here and no log survived. What the audit found:

- **Found, fixed:** `engine.mjs`, `embedding.mjs` and `rerank.mjs` spawn `llama-server` with no `"error"` listener. A binary that cannot run (wrong CPU architecture on an Intel Mac, missing exec bit, quarantine) emits `"error"` asynchronously, and an unhandled `"error"` event is an uncaught exception that ends the Node process with no handler to catch it. This is a process-wide kill that happens outside the guarded invoke path, and it fits "ready, then gone".
- **Found, fixed:** `rerank.mjs` called an undefined `spawnQuiet`, so starting the reranker always threw a ReferenceError (caught by the guard, so not a crash, but broken).
- **Found, fixed:** `server.on("error")` called `process.exit(1)` for any server error, also after listening.
- **Ruled out:** the five settings commands (`settings_model_memory`, `memory_settings_get`, `settings_compact_prompt`, `settings_engine_flags`, `settings_theme`) are plain config reads wrapped in `guard`; they fail only because the sidecar was already gone. Startup after `listen` runs nothing else (no timers, no background tasks). `log()` swallows write errors, and `console.error` ignores a closed stderr.
- **Not provable here:** that an unrunnable engine binary was the trigger on that Mac. The new `sidecar.log` will show it next time.

Defenses: `uncaughtException` and `unhandledRejection` handlers log and keep serving (crash-loop guard: exit 1 after 50 faults in 60s so the shell restarts it). A test-only `POST /__fault` route (enabled only with `LOCALAIDE_SIDECAR_FAULTS=1`) injects faults for the smoke test.

## Shell supervision

`SidecarState` gains `backend` (`BackendInfo`), `restart_lock` and `restart_attempts`. `spawn_sidecar` now pipes stderr and stdout, tees both to `sidecar.log` and the terminal, and returns the port. `spawn_supervisor` polls as in requirement 3. `restart_sidecar` (serialized by `restart_lock`) clears the port, kills the old child, spawns a new one, bumps `restarts` and emits `ready`. `restart_backend_now` backs the `restart_backend` command and resets the attempt budget. `spawn_event_forwarder` reads the port on every reconnect. `forward_to_sidecar` returns a specific message while restarting or failed. The commands are native-only (`NATIVE_ONLY_COMMANDS` in `build.rs`, implemented in `native.rs`).

## Frontend

`src/lib/platform/tauri.ts` exports `backendStatus` and `restartBackend` (no-ops outside the Tauri shell). `App.svelte` listens to `localaide:backend-state`, shows the banner, and toasts when the backend returns.
