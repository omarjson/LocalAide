# Web interface guidelines audit (0.2.6)

Rules: [vercel-labs/web-interface-guidelines command.md](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/main/command.md), fetched fresh for this audit.
Scope: `src/**/*.svelte` (105 files), `src/main.css`, `index.html`, `public/theme-init.js`.
Method: a throwaway script flagged unlabelled controls, icon-only buttons, images, div/span click handlers and `...` strings. `grep` covered `transition-all`, `outline: none`, `user-scalable`, `autofocus` and `onpaste`. Flagged lines were read by hand.

## Baseline (before changes)

`pnpm check` 0 errors, `pnpm build` ok, `pnpm test:unit` 265/265, `node scripts/smoke-test.mjs` all pass. Node 22, so pnpm warns about the `>=24` engine. pnpm needed `--store-dir` outside the repo because its default store could not open its database in the sandbox.

## Findings and fixes

### index.html

index.html:6 - no `color-scheme` / `theme-color` meta → added `<meta name="color-scheme" content="dark light">` and `theme-color` (#141414). FIXED
public/theme-init.js, src/lib/theme.ts:21 - `theme-color` must follow the page background in light theme → both set it to #f7f7f7 (light) or #141414 (dark). FIXED
index.html:6 - viewport has no `user-scalable=no` or `maximum-scale`. ✓ pass

### src/main.css

src/main.css - no `touch-action: manipulation` on controls → added. FIXED
src/main.css - no `-webkit-tap-highlight-color` → set to transparent on `html`. FIXED
src/main.css - no `overscroll-behavior` on html (fine pointer only) or on dialogs/menus/listboxes → added `html` inside `@media (pointer: fine)` and `[role=dialog|menu|listbox], [aria-modal=true]` `contain`. FIXED
src/main.css - `.tabular-nums` and heading `text-wrap: balance` not defined globally → added. FIXED
src/main.css:362 - `prefers-reduced-motion` present, plus the `data-motion="off"` switch. ✓ pass
src/main.css:160 - `color-scheme` set for dark and light. ✓ pass
src/main.css:191 - global `:focus-visible` ring; text fields use border plus ring instead. ✓ pass
src/main.css - no `transition: all` anywhere (every transition lists properties). ✓ pass
src/main.css:309 - `select option` has explicit background and color. ✓ pass

### Forms (many files)

All `input`/`textarea` without `autocomplete` (146 sites) or `name` (159 sites) → new `src/lib/formHygiene.ts`, started from `src/main.ts` (also covers `preview.html`). It sets `autocomplete="off"` and a `name` from id, aria-label or placeholder on every text field that lacks them, including fields added later. Fields that set either attribute keep it. FIXED (runtime, not per-site, to avoid editing 160 tags)
src/components/GoalPanel.svelte:349 - input lacks label → aria-label. FIXED
src/components/WebSearchSettings.svelte:101 - API key input lacks label → aria-label. FIXED
src/screens/BotScreen.svelte:346,429,445,446 - textarea/inputs lack label → aria-label. FIXED
src/screens/FleetScreen.svelte:547 - input lacks label → aria-label. FIXED
src/screens/MemoryScreen.svelte:586,615,656,666 - textarea/inputs lack label → aria-label. FIXED
src/screens/SettingsScreen.svelte:1509,1518 - passphrase inputs lack label → aria-label. FIXED
src/screens/SetupWizard.svelte:430 - search input lacks label → aria-label. FIXED
src/screens/UsageScreen.svelte:663,664,695,696,697,698 - inputs lack label → aria-label. FIXED
src/components/ChatInput.svelte:633, src/components/CustomThemeEditor.svelte:221 - file inputs, `sr-only`/`hidden` and `aria-hidden`, opened by a labelled button. ✓ pass (no change)

### Accessibility

src/components/MessageBubble.svelte:447 - icon button has only `title` → added `aria-label="Close"`. FIXED
src/components/TitleBar.svelte:144, src/screens/BrowserScreen.svelte:293 - empty click-away scrim buttons, `aria-hidden` and `tabindex=-1` by design. ✓ pass (no change)
src/App.svelte:707,999,1074 - `div role="presentation"` backdrops with click handlers; the dialogs inside handle Escape and use `FocusTrap`. ✓ pass (no change)
src/components/ModelPicker.svelte:422 - `role="option"` row with click and key handler inside a listbox. ✓ pass (no change)
Images: all have `alt`. ✓ pass

### Typography

src/screens/SetupWizard.svelte:62,187,195,275,279,282 - `...` in status text → `…`. FIXED
Placeholders such as "Search chats" (SidebarChats.svelte:97, ChatSearchBar.svelte:35, BrowserScreen.svelte:277, ModelManagerScreen.svelte:652,848, SettingsScreen.svelte:1010, SkillsScreen.svelte:295,433, MemoryScreen.svelte:728) are labels with an `aria-label`, not example values. NOT CHANGED (copy choice)

### Images

src/components/ChatInput.svelte:577 - no `width`/`height` → added 64x64 (matches `h-16 w-16`). FIXED
src/components/MessageBubble.svelte:257,448, MermaidBlock.svelte:43, SnapshotsSettings.svelte:125 - user-sized images with `max-*` CSS and no fixed size. NOT CHANGED (explicit dimensions would stretch them)

### Passes and non-issues

`transition-all`: none. `outline-none` without replacement: none, because the global `:focus-visible` rule uses `!important`. The `focus:outline-none` menu items in ModelManagerScreen.svelte:570,574,752,757 and SearchScreen.svelte:676 still get the global ring from `:focus-visible`. `onpaste` with `preventDefault`: none (ChatInput.svelte:621 handles image paste and does not block text). `autofocus`: ChatHeader.svelte:95, a single rename field, justified and marked with `svelte-ignore`.

## Responsive scaling

Playwright installed from npm, but its browser download was refused (HTTP 403 from the sandbox proxy), and the host has no Chromium, Chrome, Electron binary or Xvfb. **No browser run was possible**, so the preview harness (`preview.html`, `src/preview/shim.ts`) was not exercised at 800x560, 1024x720, 1440x900 or at 70/100/150/200% zoom. Please run those checks in CI or locally.

CSS review instead:

- Window floor is 800x560 (`src-tauri/tauri.conf.json:18-19`, `native.rs:575`); the popout floor is 640x420 (`native.rs:531`).
- Shell is `h-screen flex flex-col overflow-hidden` (`App.svelte:691`) with a `min-w-0 flex-1` content section (`App.svelte:851`). It does not use fixed pixel widths.
- Below the `lg` breakpoint (1024 CSS px) the sidebar becomes a fixed drawer with a scrim (`App.svelte:707,715`). At 150% and 200% zoom the 800 px window is 533 and 400 CSS px, so it takes the drawer layout. At 70% zoom the 1440 px window is about 2057 CSS px; content width is capped by the chat max-width, not stretched.
- The composer folds its pills to glyphs on narrow widths (`src/lib/composerFit.ts`) and Send stays visible.
- Tab strip scrolls horizontally (`TitleBar.svelte:219`).
- Nothing in this change adds fixed widths. `touch-action`, `overscroll-behavior` and `text-wrap` do not alter box sizes.

## After changes

`pnpm check` 0 errors, `pnpm build` ok, `pnpm test:unit` 265/265, `node scripts/smoke-test.mjs` all pass.
