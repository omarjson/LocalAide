# Requirements: LA monogram logo

1. The ghost mascot and the blue-spark chat bubble are replaced by the orange LA monogram (`public/logo.svg`, `#FA7C25`, transparent).
2. `GhostMascot.svelte` keeps `GhostMood` and the `mood` and `class` props; setup still works unchanged.
3. The full icon set is generated from `public/logo.svg`: Tauri PNGs 32 to 1024, `icon.icns`, `icon.ico`, `Square*Logo.png`, `StoreLogo.png`.
4. Icons of 16 to 32px stay legible; a simplified variant ships if the full mark does not.
5. Installer art (DMG background, NSIS header and sidebar, macOS icon source) uses the monogram.
6. Animation stays on the HTML wrapper (transform and opacity); `LogoMark` has no looping animation.
