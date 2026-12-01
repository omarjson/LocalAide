---
inclusion: fileMatch
fileMatchPattern: ["src/**/*.svelte"]
---

# Design audit for Svelte files

When you add or change a `src/**/*.svelte` file, run the `web-design-guidelines` skill (`.kiro/skills/web-design-guidelines/SKILL.md`) on it before you finish. It fetches the current Web Interface Guidelines and reports `file:line` findings.

- Fix labels, focus states, touch targets, overflow and wrapping findings in the same change.
- Check narrow widths (the window minimum is 800x560) and long text: give flex children `min-w-0` and let long values wrap or truncate.
- Record what you fixed and what you left in the spec for the work. The 0.2.6 audit is in `.kiro/specs/kiroween-finalize-0-2-6/audit.md`.
- Where no browser is available, say the check was a code review only.

## Logo (0.2.6)

- The logo is the orange LA monogram in `public/logo.svg`. Never recolour it per theme. Regenerate icons with `scripts/gen-icons.mjs` and installer art with `scripts/gen-installer-art.mjs` (both need `@resvg/resvg-js`, installed outside the repo). Sizes of 32px and below use the heavier small variant; check 16px renders by eye after any change. Spec: `.kiro/specs/logo-la-monogram/`.
