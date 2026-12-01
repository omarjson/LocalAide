# Design: LA monogram logo

- `LogoMark.svelte` and `GhostMascot.svelte` inline the three logo paths with a cropped viewBox (`150 170 660 660`).
- `scripts/gen-icons.mjs` renders with `@resvg/resvg-js` (not a committed dependency) and writes PNG-embedded ICO and ICNS itself.
- Small-size decision: rendered 16 and 32px PNGs were inspected. The full mark's thin strokes and the A counter blur at 16px, so sizes up to 32 use a variant with a 125 unit A stroke, 28 unit outlines on the L and crossbar, and a tighter crop. Sizes above 32 use the exact logo.
- `scripts/gen-installer-art.mjs` now reads the monogram paths, draws them on an ink rounded tile and writes to `src-tauri/installer/`.
- The mascot's CSS classes were renamed from `ghost-*` to `mark-*`; the perf test was updated to match, with the same intent (float only while working, composited).
