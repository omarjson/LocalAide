# Tasks: 0.2.6 bug-fix round 2

## Done
- [x] R1 migration, audit guard, test
- [x] R2 voice tap-to-talk, visible errors, entitlement
- [x] R3 mic beside Send
- [x] R4 memstat, probe, fleet, tests
- [x] R5 diagram cache, MermaidBlock, tests
- [x] R6 electron/version.json, bump and check scripts, banner guard, tests
- [x] R7 frameThrottle, benign filter, tests

## Verified in the sandbox (Node 22, no Rust toolchain)
`pnpm check`, `pnpm build`, `pnpm test:unit`.

## Not verified
- **Rust and the macOS bundle.** `Entitlements.plist` and `bundle.macOS.entitlements` were not built. CI on the pull request is the gate.
- **A real Mac.** The microphone prompt, `vm_stat` output on Intel and the on-screen layout were not seen. The `vm_stat` parser is tested on sample output.
- Whether the old "does nothing" had a second cause in the WKWebView permission path. If a click now shows "may not use the microphone", the system permission is the cause.
