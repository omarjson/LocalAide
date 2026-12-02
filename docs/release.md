# Releasing LocalAide

This page explains how a release is built, what CI checks, and the steps that need a person: signing certificates.

## How a release is built

1. Bump one version in `package.json` (`node scripts/bump-version.mjs <new-version>` promotes the CHANGELOG's Unreleased section too). The `version-gate` job fails if a tag does not match it, or if CHANGELOG.md has no section for it.
2. Push a tag such as `v0.1.3`, or run the "CI & Release Pipeline" workflow by hand with "Create a draft GitHub Release" ticked.
3. CI builds the installers with Tauri for macOS (Apple silicon and Intel), Windows (x64 and ARM64) and Linux (x64). Each installer carries the app's own Node 24 runtime plus the `electron/` sidecar tree, so the app runs on machines without Node installed. The model engine is not in them: the app downloads the official llama.cpp build for the user's processor the first time a model loads ([ADR-0012](adr/0012-engine-download.md)).
4. The `publish-release` job makes a **draft** release with the installers, `SHA256SUMS.txt` and `localaide-sbom.spdx.json`. Nothing is public yet.
5. A person downloads the installers from the draft, tries them on a real machine, then presses "Publish".

To test the builds without a release, put `[build-all]` in a commit message on any branch.

## Build an installer on your own computer

CI builds every release, so this is only for trying a package locally.

You need:

- **Node.js 24 or newer** and **pnpm** (see `packageManager` in `package.json`).
- **Rust 1.100.0** (the pinned toolchain; `rustup` installs it) and, on Linux, the WebKitGTK build dependencies (`sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential curl wget file libssl-dev libgtk-3-dev libayatana-appindicator3-dev librsvg2-dev libasound2-dev`).

Then, from the repository root:

```bash
pnpm install
pnpm run build
node scripts/ci/fetch-node-binary.mjs   # stages this machine's Node 24 as a bundled resource
node node_modules/@tauri-apps/cli/tauri.js build --config src-tauri/tauri.node.conf.json
```

The app downloads its model engine on first use, so a local build needs nothing else. To try your own `llama-server`, set `LOCALAIDE_LLAMA_SERVER`… (not wired in this build yet — the engine path comes from `~/.aiassistant/tools/`).

The installers land in `src-tauri/target/release/bundle/` (`dmg/`, `nsis/`, `appimage/`, `deb/`).

## What each release contains

| File | What it is |
|---|---|
| `LocalAide_<version>_x64-setup.exe`, `LocalAide_<version>_arm64-setup.exe` | Windows installers (NSIS) for x64 PCs and Windows on ARM |
| `LocalAide_<version>_aarch64.dmg`, `LocalAide_<version>_x64.dmg` | macOS disk images for Apple Silicon and Intel |
| `*.deb`, `*.AppImage` | Linux packages, built on Ubuntu 22.04 |
| `SHA256SUMS.txt` | SHA-256 of every file above. Check a download with `sha256sum -c SHA256SUMS.txt --ignore-missing` (Linux and macOS) or compare with `Get-FileHash <file>` (Windows). |
| `localaide-sbom.spdx.json` | Every npm package in the build, with versions and licenses |

Inside the app: `LICENSE`, `PRIVACY.md`, `TERMS.md` and `THIRD_PARTY_NOTICES.md`, the `electron/` sidecar tree, and the bundled Node 24 runtime the sidecar runs on.

## CPU and runtime requirements

The model engine is llama.cpp build `b12359`, downloaded from github.com/ggml-org/llama.cpp with a pinned SHA-256 for each platform (`electron/services/download.mjs`), into `~/.aiassistant/tools/`. LocalAide picks the build for the processor itself, not for the app: an x64 app on Windows on ARM still gets the ARM64 engine. The x64 Windows and Linux builds carry a CPU library for each instruction set from SSE4.2 to AVX-512 and load the one the processor supports, so processors without AVX2 work too. The macOS builds use Metal.

Tauri uses the operating system's webview (WKWebView on macOS, WebView2 on Windows, WebKitGTK on Linux), so there is no bundled Chromium — and no WebView2 download on Windows: the installer embeds the WebView2 bootstrapper. The Node 24 runtime bundled in the app runs only the local sidecar; it is not on the user's PATH.

## Signing (needs certificates)

Builds carry no Developer ID signature: Windows SmartScreen and macOS Gatekeeper warn about them, and CI only warns when the signing secrets are absent. macOS builds are ad-hoc signed instead, which embeds the entitlements from `src-tauri/Entitlements.plist` (microphone access for the webview) without changing the Gatekeeper warning. Wiring real Tauri signing (Apple Developer ID certificate for macOS, a code-signing certificate or signing command for Windows) is a follow-up; the secrets below are the ones that work would use (Settings → Secrets and variables → Actions).

### macOS

| Secret | Value |
|---|---|
| `APPLE_CERTIFICATE` (`CSC_LINK`) | A "Developer ID Application" certificate exported as `.p12`, encoded as base64 |
| `APPLE_CERTIFICATE_PASSWORD` (`CSC_KEY_PASSWORD`) | The `.p12` password |
| `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID` | For notarization: the Apple ID, an app-specific password, and the team id |

This needs a paid Apple Developer membership.

### Windows

| Secret | Value |
|---|---|
| `WINDOWS_CERTIFICATE` (`CSC_LINK`) | A code-signing certificate, `.p12`/`.pfx` as base64 (or an Azure Trusted Signing configuration) |
| `WINDOWS_CERTIFICATE_PASSWORD` (`CSC_KEY_PASSWORD`) | The certificate password |

## Updates

The in-app "Check for updates" reads the GitHub releases API and links to the newest release page when one is newer than the running version. It reports `can_install: false` in this build: LocalAide cannot replace itself yet. The Tauri updater plugin is configured with no signing key, so signed auto-updates are not wired; that is a follow-up.

User data in `~/.aiassistant/` is not touched by an update or by uninstalling.

## Installer look

The app icon lives in `src-tauri/icons/`; the Windows installer header/sidebar art and the macOS disk-image background live in `src-tauri/installer/` and are generated by `scripts/gen-installer-art.mjs` (it writes `build/installer/` — copy the files into `src-tauri/installer/`).

## Bundle identifier

The identifier is `app.localaide.desktop` in `src-tauri/tauri.conf.json`. Older Tauri installs used `com.localaide.app`; switching back would make an upgrade look like a different app to the OS.
