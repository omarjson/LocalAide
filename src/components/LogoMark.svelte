<script lang="ts">
  // The LocalAide mark: the orange LA monogram (public/logo.svg, same paths).
  // It keeps its brand colour on every theme; size it with a class. Static:
  // nothing here animates.
  let { class: className = "" }: { class?: string } = $props();
</script>

<svg
  viewBox="150 170 660 660"
  class={className}
  role="img"
  aria-label="LocalAide logo"
  xmlns="http://www.w3.org/2000/svg"
>
  <path fill="#FA7C25" d="M 238 215 L 286 215 L 286 652 Q 286 694 328 694 L 572 694 Q 614 694 614 736 L 614 745 Q 614 787 572 787 L 238 787 Q 196 787 196 745 L 196 257 Q 196 215 238 215 Z"/>
  <path fill="none" stroke="#FA7C25" stroke-width="95" stroke-linejoin="round" stroke-linecap="round" d="M 412 591 L 555 250 L 755 752"/>
  <path fill="#FA7C25" d="M 383 552 L 720 552 L 720 639 L 340 639 Z"/>
</svg>
