# Design: 0.2.6 finalize

See `requirements.md` for the criteria. The web interface audit is in `audit.md`.

## macOS title bar (R1)

`src-tauri/tauri.conf.json` sets `decorations: false` for the main window, and `native.rs` builds the pop-out window and the recreated main window with `.decorations(false)`. The earlier fix only changed `electron/main.mjs`, which does not ship. Now `src-tauri/tauri.macos.conf.json` (merged on macOS only, arrays replaced) sets `decorations: true` and `titleBarStyle: "Visible"`, and `native.rs` passes decorations on for macOS. `TitleBar.svelte` already draws no bar when `platform()` is `mac`. Test: `tests/unit/mac-native-frame.test.ts`.

## Picker (R2)

`.picker` in `ModelPicker.svelte` is a flex column with `max-height: min(32rem, calc(100vh - 6rem))`. The providers list and the models list have `min-h-0` and `overflow-y-auto`.

## Provider models (R3)

`listProviderModels` (in `electron/services/cloud.mjs`) falls back to `<base>/v1/models` and parses the three list shapes. Test: `tests/unit/provider-models.test.ts`.

## Settings display (R4)

`ProviderCard.svelte`: the title has `min-w-0` and `truncate`; the host line and error text use `overflow-wrap: anywhere`; chips are capped at `min(16rem, 100%)`. The footer already wraps (`flex-wrap`). `CodingAgentsSettings.svelte` shows the OpenCode link only when `moduleOn('opencode')`.

## Cleanup (R5)

Candidates were found by grepping every `src/components` and `src/lib` module for imports, and every script for references in `package.json`, `Makefile`, workflows, docs, tests and Tauri config. No unreferenced component or lib module was found. Removed: `cmdlist.txt` (output of the one-off command extraction, no reference), `scripts/extract-commands.mjs` (the script that wrote it, no reference), and the `LocalAide` entry, a mode-160000 gitlink with no `.gitmodules`, which showed as an empty directory.
