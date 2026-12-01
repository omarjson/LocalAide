/**
 * One render attempt per diagram. The result, a picture or the reason it
 * failed, is remembered by theme and source, so scrolling a message out of the
 * virtual list and back (which remounts the block) never draws again, and a
 * diagram that failed is never retried.
 */
export type DiagramResult = { ok: true; src: string } | { ok: false; message: string };

const MAX_ENTRIES = 200;
const done = new Map<string, DiagramResult>();
const running = new Map<string, Promise<DiagramResult>>();

export const diagramKey = (theme: string, source: string) => `${theme}\u0000${source}`;

export function cachedDiagram(key: string): DiagramResult | undefined {
  return done.get(key);
}

/** Run `draw` once per key. A thrown error becomes a remembered failure. */
export function renderDiagramOnce(key: string, draw: () => Promise<string>): Promise<DiagramResult> {
  const known = done.get(key);
  if (known) return Promise.resolve(known);
  const pending = running.get(key);
  if (pending) return pending;
  const job = (async (): Promise<DiagramResult> => {
    let result: DiagramResult;
    try {
      result = { ok: true, src: await draw() };
    } catch (e: unknown) {
      const first = e instanceof Error ? e.message.split("\n")[0].trim() : "";
      result = { ok: false, message: first || "This diagram could not be drawn." };
    }
    if (done.size >= MAX_ENTRIES) done.delete(done.keys().next().value as string);
    done.set(key, result);
    running.delete(key);
    return result;
  })();
  running.set(key, job);
  return job;
}

export function clearDiagramCache(): void {
  done.clear();
  running.clear();
}
