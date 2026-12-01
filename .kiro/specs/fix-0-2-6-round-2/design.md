# Design: 0.2.6 bug-fix round 2

## R1 cloud_audit
`CREATE TABLE IF NOT EXISTS` never adds columns to a table an older build made. `migrate()` in `electron/core/db.mjs` now adds each missing `cloud_audit` column. `auditRow` in `electron/services/cloud.mjs` catches and logs its own failure. Test: `tests/unit/cloud-audit-migration.test.ts` (fails on the old code, passes now).

## R2, R3 voice
Cause: the button recorded only while held. A click ran `begin()` then `end()` at once, which waited for the microphone, then stopped on a recording under 0.3 s ("too short"), so a click looked like nothing. Errors were also drawn in a panel inside the composer that can be clipped. Changes: tap to start and tap to send (a press of 500 ms or more is hold-to-talk); every failure also raises a toast; `micErrorMessage` maps getUserMedia errors to plain sentences; `getUserMedia` gets a 20 s timeout and a check for a missing `navigator.mediaDevices`; transcription failures read "Speech to text is not available: ...". `src-tauri/Entitlements.plist` adds `com.apple.security.device.audio-input` for hardened-runtime macOS builds, referenced from `bundle.macOS.entitlements`. The button moves into the right-hand cluster just before Send.

## R4 memory
`electron/services/memstat.mjs`: `parseVmStat` (free + inactive + speculative + purgeable pages), `parseMemInfo` (`MemAvailable`), `availableMemoryBytes`, `modelBudgetBytes` = min(share of (total - 2 GB reserve), available - reserve). Used by `probe.mjs` and `fleet.mjs`.

## R5 mermaid
`src/lib/diagramCache.ts` runs one render per theme and source and remembers failures. `MermaidBlock.svelte` calls `mermaid.parse` first, sets `suppressErrorRendering`, and removes any element mermaid leaves behind.

## R6 update banner
Cause: the packaged app bundles only `electron/`, so `require("../../package.json")` failed and `appVersion()` returned "0.0.0". Any release then looked newer, including the published 0.2.4. `electron/version.json` now travels with the backend. `bump-version.mjs` and `scripts/ci/check-versions.mjs` keep it equal to `package.json`. `fleet.mjs` and `share.mjs` use the same function. `latest_version` never falls below the running version, and the renderer checks `offersUpdate` before showing a banner.

## R7 ResizeObserver
The composer fit loop, the tab indicator and the HTML frame bridge changed layout inside the observer callback. Each now runs once per animation frame (`frameThrottle`), and the frame bridge posts only a changed height. `isBenignBrowserError` filters the warning in `App.svelte`'s `error` and `unhandledrejection` handlers. The message list uses TanStack Virtual's own observer, which the filter covers.
