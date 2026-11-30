# Requirements: 0.2.6 paste and sidecar resilience

> **How this spec was made.** Written during the bug-fix round after the user tested the rebuilt 0.2.6 draft on an Intel Mac. It follows the shape of `.kiro/specs/kiroween-finalize-0-2-6/`. The session link and pull request are added by the orchestrator.

## Introduction

Two bugs: Command+V did nothing anywhere in the app, and the backend stopped answering shortly after start ("Could not reach the LocalAide backend" for `127.0.0.1:<port>/invoke`, with five settings loads failing).

## Glossary

- **Shell:** `src-tauri/`, the Tauri app.
- **Sidecar:** `electron/sidecar.mjs`, the Node backend the shell spawns.
- **Supervisor:** the shell thread that health-checks and restarts the sidecar (`spawn_supervisor` in `src-tauri/src/lib.rs`).

## Requirement 1: clipboard shortcuts work

1. THE SHELL SHALL have an Edit menu with Cut, Copy, Paste and Select All on every platform, and Undo and Redo on macOS.
2. THE FRONTEND SHALL NOT swallow Cmd/Ctrl+V, C, X, A or Z in a keydown handler.

## Requirement 2: nothing outside the request path kills the sidecar

1. WHEN a child process the sidecar starts cannot run, THE SIDECAR SHALL log the failure and keep serving.
2. WHEN an uncaught exception or unhandled rejection happens, THE SIDECAR SHALL log the stack (stderr and `app.log`) and keep serving, unless more than 50 happen in 60 seconds, in which case it exits non-zero.
3. A server-level error after listening SHALL NOT end the process.

## Requirement 3: the shell recovers a dead sidecar

1. THE SUPERVISOR SHALL probe `GET /health` every 5 seconds and restart the sidecar when the process has exited, or after 3 failed probes in a row.
2. Restarts SHALL back off 1s, 2s, 4s, 8s, 16s (cap 30s) and stop after 5 consecutive attempts; 60 seconds of health resets the count.
3. EACH restart SHALL store the new port, and the event stream SHALL reconnect to it.
4. THE SHELL SHALL emit `localaide:backend-state` (`starting`, `ready`, `restarting`, `failed`) and offer `backend_status` and `restart_backend` commands.
5. THE UI SHALL show a banner with a Restart backend button while the state is `restarting` or `failed`.

## Requirement 4: a crash leaves a log

1. THE SHELL SHALL append the sidecar's stdout and stderr to `<app data>/logs/sidecar.log` (rotated at 4 MB), and still print stderr to the terminal.
2. THE BANNER SHALL show the log path.

## Requirement 5: tests

1. `scripts/smoke-sidecar.mjs` SHALL check that a failing command, and injected throw, rejection and unhandled child-process error faults, leave the sidecar healthy with the same pid.
2. It SHALL check the contract the supervisor relies on: a killed sidecar fails the health probe, and a respawned one reports a new port and answers invokes.
