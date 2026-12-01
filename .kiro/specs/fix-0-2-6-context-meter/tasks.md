# Tasks: 0.2.6 context meter

## Done
- [x] R1 anchor to last prompt
- [x] R2 cache counts through the usage frame
- [x] R3 reasoning tokens as output
- [x] R4 unclamped percent
- [x] R5 real engine limit
- [x] R6 Arabic factor, wider calibration
- [x] Unit tests: `tests/unit/context-meter-round.test.ts`

## Verified in the sandbox (Node 22, no network, no Rust toolchain)
- `node --test tests/unit/*.test.ts`: 294 pass.
- `pnpm check` (svelte-check) could not run: dependencies cannot be installed offline. CI is the gate. No Rust code changed, and Rust is not verified here.
