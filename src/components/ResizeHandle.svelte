<script lang="ts">
  // A thin drag handle on the edge of a panel. Pointer drag and the arrow
  // keys both resize it (Home and End jump to the limits); the parent keeps
  // the width and remembers it.
  import { dragWidth, keyWidth } from "../lib/resize";

  interface Props {
    width: number;
    min: number;
    max: number;
    /** Which side of the panel the handle is on. */
    edge: "right" | "left";
    label: string;
    onResize: (width: number) => void;
    /** Called when a drag or key press ends, so the width can be saved. */
    onCommit?: (width: number) => void;
    /** Called when a drag starts and ends, so the panel can skip its width animation. */
    onDragChange?: (dragging: boolean) => void;
  }
  let { width, min, max, edge, label, onResize, onCommit, onDragChange }: Props = $props();

  let dragging = $state(false);
  let startX = 0;
  let startWidth = 0;
  let latest = 0;

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragging = true;
    onDragChange?.(true);
    startX = e.clientX;
    startWidth = width;
    latest = width;
  };
  const onPointerMove = (e: PointerEvent) => {
    if (!dragging) return;
    latest = dragWidth(startWidth, e.clientX - startX, edge, min, max);
    onResize(latest);
  };
  const end = () => {
    if (!dragging) return;
    dragging = false;
    onDragChange?.(false);
    onCommit?.(latest);
  };
  const onKeydown = (e: KeyboardEvent) => {
    const next = keyWidth(e.key, width, edge, min, max, e.shiftKey ? 48 : 16);
    if (next === null) return;
    e.preventDefault();
    onResize(next);
    onCommit?.(next);
  };
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -- A separator that can be dragged and moved with the arrow keys is a focusable widget (ARIA window splitter). -->
<div
  role="separator"
  aria-orientation="vertical"
  aria-label={label}
  aria-valuenow={width}
  aria-valuemin={min}
  aria-valuemax={max}
  tabindex="0"
  class={`resize-handle absolute top-0 bottom-0 z-20 hidden w-1.5 cursor-col-resize touch-none lg:block ${edge === "right" ? "-right-[3px]" : "-left-[3px]"} ${dragging ? "is-dragging" : ""}`}
  onpointerdown={onPointerDown}
  onpointermove={onPointerMove}
  onpointerup={end}
  onpointercancel={end}
  onkeydown={onKeydown}
></div>

<style>
  .resize-handle {
    background: transparent;
    transition: background-color var(--dur-fast) ease-out;
  }
  .resize-handle:hover,
  .resize-handle.is-dragging,
  .resize-handle:focus-visible {
    background: var(--color-ember-400);
    outline: none;
  }
</style>
