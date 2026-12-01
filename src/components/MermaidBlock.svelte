<script lang="ts">
  // A ```mermaid diagram. Mermaid loads only when a chat has one. The
  // result is shown as an image, so nothing in the diagram can run.
  import { currentTheme } from "../lib/theme";
  import { cachedDiagram, diagramKey, renderDiagramOnce } from "../lib/diagramCache";

  let { source }: { source: string } = $props();

  let src = $state<string | null>(null);
  let failed = $state<string | null>(null);
  let counter = 0;

  // Mermaid's own error output is a big "Syntax error" graphic it appends to
  // the page. Remove anything it left behind for this render id.
  const sweep = (id: string) => {
    document.getElementById(id)?.remove();
    document.getElementById(`d${id}`)?.remove();
  };

  const draw = async (code: string, theme: string): Promise<string> => {
    const { default: mermaid } = await import("mermaid");
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true,
      theme: theme === "light" ? "default" : "dark",
      htmlLabels: false,
      flowchart: { htmlLabels: false },
      fontFamily: "system-ui, -apple-system, 'Segoe UI', sans-serif",
    });
    // Parse first: invalid text (a model's prose-style "bar title ...") is
    // rejected here without touching the page.
    await mermaid.parse(code);
    counter += 1;
    const id = `la-mermaid-${Date.now()}-${counter}`;
    try {
      const { svg } = await mermaid.render(id, code);
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    } finally {
      sweep(id);
    }
  };

  $effect(() => {
    const code = source;
    const theme = currentTheme();
    const key = diagramKey(theme, code);
    let stale = false;
    const known = cachedDiagram(key);
    if (known) {
      src = known.ok ? known.src : null;
      failed = known.ok ? null : known.message;
      return;
    }
    src = null;
    failed = null;
    void renderDiagramOnce(key, () => draw(code, theme)).then((result) => {
      if (stale) return;
      src = result.ok ? result.src : null;
      failed = result.ok ? null : result.message;
    });
    return () => {
      stale = true;
    };
  });
</script>

{#if src && !failed}
  <figure class="diagram"><img {src} alt="Diagram" class="mx-auto max-h-[32rem] max-w-full" /></figure>
{:else if failed}
  <div class="rounded-xl border border-ink-700 bg-ink-950">
    <p class="border-b border-ink-800 px-3 py-1.5 text-xs text-ink-500">Could not draw this diagram ({failed}). Showing its source instead.</p>
    <pre class="overflow-x-auto p-3 font-mono text-[13px] leading-6 text-ink-300">{source}</pre>
  </div>
{:else}
  <div class="diagram skeleton h-40" aria-label="Drawing the diagram"></div>
{/if}

<style>
  .diagram {
    border-radius: 0.75rem;
    border: 1px solid var(--color-ink-700);
    background: var(--color-ink-950);
    padding: 1rem;
  }
</style>
