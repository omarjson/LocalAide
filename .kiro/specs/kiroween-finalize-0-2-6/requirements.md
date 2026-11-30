# Requirements: 0.2.6 finalize for Kiroween

> **How this spec was made.** Written during the 0.2.6 finalize pass, after the fixes, in the shape of `.kiro/specs/polish-0-2-4/`. It records what was changed and what was and was not verified. The Kiro session link and the pull request are added by the orchestrator, not here.

## Introduction

LocalAide 0.2.6 ships a Tauri shell with a Node sidecar. A last round of fixes was needed before the Kiroween submission: the macOS window had no native title bar, the model picker could grow past the window, a provider named "server" showed no models, and the code carried a few stray files. This pass fixes those and updates the Kiro artifacts (spec, steering, hook, log, changelog). It does not push, merge, tag or release.

## Glossary

- **Shell:** `src-tauri/`, the Tauri v2 app that ships.
- **Sidecar:** `electron/sidecar.mjs`, the Node backend the shell spawns.
- **Picker:** `src/components/ModelPicker.svelte`, the chat's model menu.
- **Provider card:** `src/components/ProviderCard.svelte`, one provider in Settings.

## Requirement 1: native macOS title bar

1. WHEN the app runs on macOS, THE SYSTEM SHALL create the main window and pop-out windows with native decorations.
2. WHERE the platform is Windows or Linux, THE SYSTEM SHALL keep the in-app title bar (`decorations: false`).

## Requirement 2: bounded model picker

1. THE SYSTEM SHALL cap the picker height at `min(32rem, 100vh - 6rem)`.
2. WHEN there are more providers or models than fit, THE SYSTEM SHALL scroll inside the picker so every provider is reachable at 800x560.

## Requirement 3: providers list their models

1. WHEN a provider's base address has no `/v1` and `GET <base>/models` gives no models, THE SYSTEM SHALL try `GET <base>/v1/models`.
2. THE SYSTEM SHALL accept an OpenAI-style `data` list, a `models` list or a bare array, with `id`, `name` or `model` as the model id.

## Requirement 4: settings display

1. WHEN a provider name, host, error or model id is long, THE SYSTEM SHALL wrap or truncate it inside the card at narrow widths.
2. THE SYSTEM SHALL show the OpenCode link only when the OpenCode module is on.

## Requirement 5: cleanup and docs

1. THE SYSTEM SHALL not keep files that nothing references (stray `cmdlist.txt`, `scripts/extract-commands.mjs`, the empty `LocalAide` gitlink).
2. THE steering files SHALL describe the shipped shell (Tauri), the sidecar and the dev shell as they are in the tree.
3. WHEN a Svelte file is edited, THE hook SHALL ask for a `web-design-guidelines` review.
