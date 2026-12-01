# Tasks: 0.2.6 bug-fix round 3

## Done
- [x] R1 R2 live push through the JSON envelope, with a queue
- [x] R3 readable provider failures
- [x] R4 unit test

## Verified in the sandbox (Node 22, no network, no Rust toolchain)
- `node --test tests/unit/*.test.ts`: 288 pass.
- `pnpm check` (svelte-check) could not run: dependencies cannot be installed offline. CI is the gate. No Rust or renderer code changed.
