# Tasks: 0.2.6 paste and sidecar resilience

Requirement ids refer to `requirements.md`.

## Done

- [x] R1 Edit menu in `build_app_menu`; frontend keydown audit.
- [x] R2 `error` listeners on engine, embedding and rerank spawns; fix the undefined `spawnQuiet`; process-level handlers; server error no longer exits after listen.
- [x] R3 supervisor, backoff and cap, `backend_status`, `restart_backend`, `localaide:backend-state`, banner.
- [x] R4 `sidecar.log` in the app data `logs/` directory.
- [x] R5 smoke test extended.

## Verified in the sandbox (Node 22, no Rust toolchain)

`pnpm check`, `pnpm test:unit` and `pnpm smoke:sidecar` (see the pull request for the numbers). Node 22 is below `engines` (`>=24`); pnpm warns, the checks still run.

## Not verified

- **Rust.** `lib.rs`, `native.rs` and `build.rs` changes were written without a compiler. CI on the pull request (`cargo clippy -D warnings`, `cargo test`) is the gate. Added Rust unit tests: `restart_backoff_doubles_and_caps`, `pump_lines_splits_lines_and_survives_bad_utf8`.
- **The Edit menu and paste on a real Mac.** Not seen working.
- **The restart path end to end.** The smoke test models the shell's contract in Node; the Rust supervisor itself never ran.
- **The actual crash cause on the user's Mac.** See `design.md`; the next `sidecar.log` will tell.
