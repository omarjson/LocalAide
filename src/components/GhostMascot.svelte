<script lang="ts" module>
  export type GhostMood = "hello" | "looking" | "working" | "done";
</script>

<script lang="ts">
  // The LA monogram as setup's guide (the name GhostMascot is kept so the
  // wizard's imports and the GhostMood type do not change). Motion moves the
  // HTML wrapper (transform and opacity), never an SVG child: SVG children
  // animate on WebKit's main thread, which is what heated the operator's Mac
  // in 0.2.2. The float runs only while `mood` is "working"; the rest play
  // once. "looking" is a still, slightly turned pose.
  let { mood = "hello", class: className = "" }: { mood?: GhostMood; class?: string } = $props();
</script>

<div class={`mark mark-${mood} ${className}`} aria-hidden="true">
  <svg viewBox="150 170 660 660" xmlns="http://www.w3.org/2000/svg">
  <path fill="#FA7C25" d="M 238 215 L 286 215 L 286 652 Q 286 694 328 694 L 572 694 Q 614 694 614 736 L 614 745 Q 614 787 572 787 L 238 787 Q 196 787 196 745 L 196 257 Q 196 215 238 215 Z"/>
  <path fill="none" stroke="#FA7C25" stroke-width="95" stroke-linejoin="round" stroke-linecap="round" d="M 412 591 L 555 250 L 755 752"/>
  <path fill="#FA7C25" d="M 383 552 L 720 552 L 720 639 L 340 639 Z"/>
  </svg>
</div>

<style>
  .mark {
    display: inline-block;
    will-change: transform;
  }
  .mark svg {
    display: block;
    height: 100%;
    width: 100%;
  }
  .mark-hello {
    animation: mark-hello 900ms cubic-bezier(0.23, 1, 0.32, 1) 1;
  }
  .mark-looking {
    transform: rotate(-5deg) translateY(-2px);
  }
  .mark-working {
    animation: mark-float 2.4s ease-in-out infinite;
  }
  .mark-done {
    animation: mark-pop 700ms cubic-bezier(0.34, 1.56, 0.64, 1) 1;
  }
  @keyframes mark-hello {
    0% { transform: translateY(10px) rotate(-6deg); opacity: 0; }
    60% { transform: translateY(-3px) rotate(3deg); opacity: 1; }
    100% { transform: none; }
  }
  @keyframes mark-float {
    0%, 100% { transform: translateY(0); }
    50% { transform: translateY(-7px); }
  }
  @keyframes mark-pop {
    0% { transform: scale(0.8); }
    55% { transform: scale(1.08); }
    100% { transform: scale(1); }
  }
  @media (prefers-reduced-motion: reduce) {
    .mark {
      animation: none !important;
    }
  }
</style>
