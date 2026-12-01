<script lang="ts">
  // An interface mockup or small page from a ```html block. It runs in a
  // frame from a blob URL built here, wrapped with the same strict policy
  // the old mockup: scheme used (no network, no app access, meta CSP) and
  // sandboxed without same-origin. A button on it can call
  // localaide.choose("…") to send the user's pick.
  import Icon from "./Icon.svelte";
  import { errorMessage } from "../lib/api/client";

  let { source, onChoose }: { source: string; onChoose?: (text: string) => void } = $props();

  let frame = $state<HTMLIFrameElement>();
  let url = $state<string | null>(null);
  let failed = $state<string | null>(null);
  let height = $state(320);
  let showCode = $state(false);
  let chosen = $state<string | null>(null);

  /// What a mockup page may do. connect-src is not listed, so it falls back to
  /// 'none': no fetch, no WebSocket.
  const FRAME_CSP =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'; base-uri 'none'; frame-src 'none'; worker-src 'none'";

  /// Script added to every page: `localaide.choose(text)` sends the user's
  /// pick to the chat, and the page reports its height so the frame fits.
  const BRIDGE = `<script>
(function(){
  var sent = false;
  window.localaide = { choose: function(text){
    if (sent) return false;
    text = String(text == null ? "" : text).slice(0, 500);
    if (!text.trim()) return false;
    sent = true;
    parent.postMessage({ localaide: "choose", text: text }, "*");
    return true;
  }};
  var last = -1, queued = false;
  function size(){ var h = document.documentElement.scrollHeight; if (h === last) return; last = h; parent.postMessage({ localaide: "size", height: h }, "*"); }
  function later(){ if (queued) return; queued = true; requestAnimationFrame(function(){ queued = false; size(); }); }
  addEventListener("load", size);
  new ResizeObserver(later).observe(document.documentElement);
})();
<\/script>`;

  function wrapFrame(html: string): string {
    return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><meta name="viewport" content="width=device-width, initial-scale=1"><style>html,body{margin:0;font-family:system-ui,-apple-system,'Segoe UI',sans-serif}</style>${BRIDGE}</head><body>${html}</body></html>`;
  }

  $effect(() => {
    const html = source;
    let stale = false;
    let objectUrl: string | null = null;
    try {
      objectUrl = URL.createObjectURL(new Blob([wrapFrame(html)], { type: "text/html" }));
      if (!stale) url = objectUrl;
      else URL.revokeObjectURL(objectUrl);
    } catch (e: unknown) {
      if (!stale) failed = errorMessage(e);
    }
    return () => {
      stale = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  });

  $effect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { localaide?: string; height?: number; text?: string } | null;
      if (data?.localaide === "size" && typeof data.height === "number") {
        height = Math.max(120, Math.min(720, Math.ceil(data.height)));
      } else if (data?.localaide === "choose" && typeof data.text === "string") {
        // Only a pick the user made by clicking in the frame counts.
        if (chosen || !onChoose || document.activeElement !== frame) return;
        chosen = data.text.slice(0, 500);
        onChoose(chosen);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  });
</script>

<figure class="frame">
  <div class="frame-bar">
    <Icon name="window" class="h-3.5 w-3.5" />
    <span>Mockup</span>
    <span class="text-ink-600">·</span>
    <span class="text-ink-500">Sandboxed: no internet, no access to your files</span>
    <button type="button" class="ml-auto rounded px-1.5 py-0.5 hover:bg-veil/5 hover:text-ink-100" aria-pressed={showCode} onclick={() => (showCode = !showCode)}>{showCode ? "Show page" : "Show code"}</button>
  </div>
  {#if showCode}
    <pre class="max-h-96 overflow-auto p-3 font-mono text-[12.5px] leading-5 text-ink-300">{source}</pre>
  {:else if failed}
    <p class="p-3 text-sm text-rose-300">{failed}</p>
  {:else if url}
    <iframe bind:this={frame} src={url} title="Mockup from the answer" sandbox="allow-scripts" referrerpolicy="no-referrer" style={`height:${height}px`} class="block w-full bg-white"></iframe>
  {:else}
    <div class="skeleton h-40"></div>
  {/if}
  {#if chosen}
    <p class="flex items-center gap-2 border-t border-ink-800 px-3 py-1.5 text-[13px] text-ink-300"><Icon name="check" class="h-3.5 w-3.5 text-emerald-400" />You picked “{chosen}”.</p>
  {/if}
</figure>

<style>
  .frame {
    overflow: hidden;
    border-radius: 0.75rem;
    border: 1px solid var(--color-ink-700);
    background: var(--color-ink-950);
  }
  .frame-bar {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    border-bottom: 1px solid var(--color-ink-800);
    padding: 0.35rem 0.75rem;
    font-size: 0.75rem;
    color: var(--color-ink-400);
  }
</style>
