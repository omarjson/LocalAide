<script lang="ts">
  // The LocalAide mark: a chat bubble drawn in currentColor so it reads as a
  // plain glyph in chrome, message headers and tabs, with a blue spark as the
  // accent. public/logo.svg is the same mark on a tile (favicon and app icon).
  let { class: className = "" }: { class?: string } = $props();
</script>

<svg
  viewBox="0 0 512 512"
  class={className}
  role="img"
  aria-label="LocalAide logo"
  xmlns="http://www.w3.org/2000/svg"
>
  <path
    d="M168 112h176a72 72 0 0 1 72 72v88a72 72 0 0 1-72 72H256l-72 68v-68h-16a72 72 0 0 1-72-72v-88a72 72 0 0 1 72-72z"
    fill="currentColor"
  />
  <path d="M256 168Q266 218 316 228Q266 238 256 288Q246 238 196 228Q246 218 256 168z" fill="var(--color-ember-500)" />
</svg>
