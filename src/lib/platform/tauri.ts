/**
 * The IPC surface the app was written against, backed by Electron.
 *
 * Every component imports `@tauri-apps/api/*`; Vite aliases those specifiers
 * here. Nothing in the UI changed: the names, argument shapes and streaming
 * behaviour are the ones the Tauri build had. The browser preview keeps
 * working because the preview shim installs the same globals this reads.
 */

type Frame = { index?: number; message?: unknown; end?: unknown };
type Callback = (frame: Frame) => void;

type Internals = {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  transformCallback?: (cb: Callback, once?: boolean) => number;
  unregisterCallback?: (id: number) => void;
  convertFileSrc?: (path: string, protocol?: string) => string;
  metadata?: {
    currentWindow?: { label?: string };
    currentWebview?: { label?: string; windowLabel?: string };
  };
};

type Bridge = {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  on: (name: string, cb: (payload: unknown) => void) => () => void;
  convertFileSrc: (path: string, protocol?: string) => string;
  version: () => Promise<string>;
  window: {
    minimize: () => Promise<void>;
    toggleMaximize: () => Promise<void>;
    close: () => Promise<void>;
    isMaximized: () => Promise<boolean>;
    onMaximized: (cb: (maximized: boolean) => void) => () => void;
    /** Opens a chat tab in its own window (pop-out). Absent in the preview. */
    popoutChat?: (threadId: string) => Promise<void>;
  };
  pathForFile: (file: File) => string;
};

export type InvokeArgs = Record<string, unknown>;

const globals = () => globalThis as unknown as {
  __LOCALAIDE__?: Bridge;
  __TAURI_INTERNALS__?: Internals;
  __LOCALAIDE_PREVIEW__?: boolean;
};

const bridge = (): Bridge | null => globals().__LOCALAIDE__ ?? null;

/** A streaming channel: the backend sends frames, `onmessage` sees each one. */
export class Channel<T> {
  id: number;
  onmessage: (message: T) => void = () => {};
  private next = 0;
  private pending = new Map<number, T>();

  constructor(onmessage?: (message: T) => void) {
    if (onmessage) this.onmessage = onmessage;
    const internals = globals().__TAURI_INTERNALS__;
    const handler: Callback = (frame) => {
      const index = typeof frame?.index === "number" ? frame.index : this.next;
      if (frame && "end" in frame) return;
      const message = frame?.message as T;
      if (index === this.next) {
        this.deliver(message);
        this.next += 1;
        let queued = this.pending.get(this.next);
        while (queued !== undefined) {
          this.pending.delete(this.next);
          this.deliver(queued);
          this.next += 1;
          queued = this.pending.get(this.next);
        }
      } else {
        this.pending.set(index, message);
      }
    };
    if (bridge()) {
      // Electron: the preload owns routing — it hands frames to the callback
      // id transformCallback returns, on a per-window base, so ids never
      // collide across windows.
      this.id = internals?.transformCallback ? internals.transformCallback(handler) : nextChannelId();
      if (!internals?.transformCallback) localChannels.set(this.id, handler);
      return;
    }
    // Real Tauri (and the browser preview): the shell broadcasts frames as
    // `localaide:frame` events and this module routes them by id. The id
    // comes from a random per-page-load base: the real runtime's
    // transformCallback ids restart at the same value in every webview, so
    // they would collide across windows and a pop-out could steal the main
    // window's frames.
    this.id = nextChannelId();
    localChannels.set(this.id, handler);
    if (internals) void ensureFrameSubscription();
  }

  private deliver(message: T) {
    try {
      this.onmessage?.(message);
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }

  toJSON() {
    return { __channelId: this.id };
  }
}

let channelSeq = Math.floor(Math.random() * 1_000_000_000);
const localChannels = new Map<number, Callback>();
const nextChannelId = () => ++channelSeq;

/** The one `localaide:frame` subscription the Tauri path needs: frames the
    shell broadcasts arrive as Tauri events and are routed to the Channel
    that owns their id. Started lazily on the first Channel, so the Electron
    path never pays for it; invoke() awaits it before any command carrying
    a channel, so no frame can arrive before the listener is registered. */
let frameSubscription: Promise<void> | null = null;
function ensureFrameSubscription(): Promise<void> {
  if (!frameSubscription) {
    frameSubscription = listen<{ type?: string; channelId?: number; message?: unknown }>(
      "localaide:frame",
      (event) => {
        const payload = event.payload;
        if (payload && typeof payload.channelId === "number") {
          deliverFrame(payload.channelId, { message: payload.message });
        }
      },
    ).then(
      () => undefined,
      () => undefined,
    );
  }
  return frameSubscription;
}

/** Frames the Electron bridge routed to a channel created here, or the
    `localaide:frame` subscription in the Tauri path. */
export function deliverFrame(channelId: number, frame: Frame) {
  localChannels.get(channelId)?.(frame);
}

export async function invoke<T>(cmd: string, args: InvokeArgs = {}): Promise<T> {
  const local = bridge();
  if (local) return (await local.invoke(cmd, args)) as T;
  const internals = globals().__TAURI_INTERNALS__;
  if (internals) {
    // A streaming command's first frame can only arrive after the frame
    // subscription is registered; the sidecar starts streaming after the
    // invoke reaches it, so awaiting here closes the race.
    if (Object.values(args).some((value) => value instanceof Channel)) {
      await ensureFrameSubscription();
    }
    return (await internals.invoke(cmd, args)) as T;
  }
  throw { code: "NO_BACKEND", message: "LocalAide's backend is not running." };
}

export function convertFileSrc(filePath: string, protocol = "asset"): string {
  const local = bridge();
  if (local) return local.convertFileSrc(filePath, protocol);
  const internals = globals().__TAURI_INTERNALS__;
  return internals?.convertFileSrc?.(filePath, protocol) ?? filePath;
}

/** A named app event (engine-status, automations, downloads). */
export async function listen<T>(
  event: string,
  handler: (event: { event: string; id: number; payload: T }) => void,
): Promise<() => void> {
  const local = bridge();
  if (local) {
    const off = local.on(event, (payload) => handler({ event, id: 0, payload: payload as T }));
    return off;
  }
  const internals = globals().__TAURI_INTERNALS__;
  if (internals?.transformCallback) {
    const id = internals.transformCallback((frame) => handler(frame as { event: string; id: number; payload: T }));
    await invoke("plugin:event|listen", { event, target: { kind: "Any" }, handler: id });
    return () => {
      void invoke("plugin:event|unlisten", { event, eventId: id }).catch(() => undefined);
    };
  }
  return () => undefined;
}

export async function emit(event: string, payload?: unknown): Promise<void> {
  await invoke("plugin:event|emit", { event, payload });
}

export async function getVersion(): Promise<string> {
  const local = bridge();
  if (local) return local.version();
  try {
    return await invoke<string>("plugin:app|version");
  } catch {
    return "0.0.0";
  }
}

/** The window controls the title bar drives. */
export function getCurrentWindow() {
  const local = bridge();
  const noop = async () => undefined;
  const onResized = async (cb: () => void) => {
    if (typeof window === "undefined") return () => undefined;
    const onResize = () => cb();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  };
  const onCloseRequested = async () => () => undefined;
  if (local) {
    return {
      label: "main",
      minimize: () => local.window.minimize(),
      toggleMaximize: () => local.window.toggleMaximize(),
      close: () => local.window.close(),
      destroy: () => local.window.close(),
      isMaximized: async () => local.window.isMaximized(),
      onResized,
      onCloseRequested,
    };
  }
  // Real Tauri (no Electron bridge): the same controls through Tauri's
  // core window plugin. Without this the title-bar buttons are dead, since
  // the bridge is the only other path to them.
  const internals = globals().__TAURI_INTERNALS__;
  if (internals) {
    // The runtime reports this webview's own label — "main", or
    // "popout-<threadId>" in a pop-out — so the title bar drives its own
    // window instead of the main one. (The Electron preload reports
    // "main", which is right there because the bridge path is used.)
    const label = internals.metadata?.currentWindow?.label ?? "main";
    const winInvoke = (cmd: string) => internals.invoke(cmd, { label });
    return {
      label,
      minimize: () => winInvoke("plugin:window|minimize"),
      toggleMaximize: () => winInvoke("plugin:window|toggle_maximize"),
      close: () => winInvoke("plugin:window|close"),
      destroy: () => winInvoke("plugin:window|close"),
      isMaximized: async () => {
        try {
          return (await winInvoke("plugin:window|is_maximized")) === true;
        } catch {
          return false;
        }
      },
      onResized,
      onCloseRequested,
    };
  }
  return {
    label: "main",
    minimize: () => noop(),
    toggleMaximize: () => noop(),
    close: () => noop(),
    destroy: () => noop(),
    isMaximized: async () => false,
    onResized,
    onCloseRequested,
  };
}

/** Opens a chat in its own window. In the browser preview (no backend)
    this is a no-op: there is no second window to open. */
export function popoutChat(threadId: string): void {
  const local = bridge();
  if (local?.window.popoutChat) {
    void local.window.popoutChat(threadId)?.catch(() => undefined);
    return;
  }
  // Real Tauri: the shell creates the pop-out window (`window_popout`).
  if (globals().__TAURI_INTERNALS__) {
    void invoke("window_popout", { threadId }).catch(() => undefined);
  }
}

/** Closes the boot splash. Only the real Tauri shell shows one; anywhere
    else this is a no-op. The app calls it once it has mounted. */
export function splashClose(): void {
  if (!bridge() && globals().__TAURI_INTERNALS__) {
    void invoke("splash_close").catch(() => undefined);
  }
}

/** The backend process state the Tauri shell reports (it restarts the
    sidecar when it dies; see `localaide:backend-state`). */
export type BackendInfo = {
  state: "starting" | "ready" | "restarting" | "failed";
  message: string | null;
  restarts: number;
  /** Where the backend writes its log, for the user to send along. */
  log_path: string;
};

export const BACKEND_STATE_EVENT = "localaide:backend-state";

/** Current backend state. Null outside the real Tauri shell (Electron and
    the browser preview have no separately supervised backend). */
export async function backendStatus(): Promise<BackendInfo | null> {
  if (bridge() || !globals().__TAURI_INTERNALS__) return null;
  try {
    return await invoke<BackendInfo>("backend_status");
  } catch {
    return null;
  }
}

/** Restarts the backend (Tauri shell only) and resolves with its new state. */
export async function restartBackend(): Promise<BackendInfo | null> {
  if (bridge() || !globals().__TAURI_INTERNALS__) return null;
  return invoke<BackendInfo>("restart_backend");
}

/** Files dropped on the window, as paths the backend can read. */
export function getCurrentWebview() {
  return {
    label: "main",
    onDragDropEvent: async (
      handler: (event: { payload: { type: string; paths?: string[]; position?: { x: number; y: number } } }) => void,
    ) => {
      if (typeof window === "undefined") return () => undefined;
      // Real Tauri (no Electron bridge): the webview emits drag events with
      // real file paths, so dropped files attach. The DOM branch below can
      // only see File objects, whose paths need the bridge.
      if (!bridge() && globals().__TAURI_INTERNALS__) {
        const unlistens: Array<() => void> = [];
        const on = async (name: string, type: string) => {
          const off = await listen<{ paths?: string[]; position?: { x: number; y: number } }>(
            name,
            (event) => {
              handler({
                payload: {
                  type,
                  paths: event.payload.paths ?? [],
                  position: event.payload.position,
                },
              });
            },
          );
          unlistens.push(off);
        };
        await on("tauri://drag-enter", "enter");
        await on("tauri://drag-over", "over");
        await on("tauri://drag-drop", "drop");
        await on("tauri://drag-leave", "leave");
        return () => {
          for (const off of unlistens) off();
        };
      }
      const pathOf = (file: File): string => {
        const local = bridge();
        try {
          return local ? local.pathForFile(file) : "";
        } catch {
          return "";
        }
      };
      let depth = 0;
      const onEnter = (e: DragEvent) => {
        depth += 1;
        if (depth === 1) handler({ payload: { type: "enter", paths: [] } });
        e.preventDefault();
      };
      const onOver = (e: DragEvent) => {
        e.preventDefault();
        handler({ payload: { type: "over", paths: [] } });
      };
      const onLeave = () => {
        depth = Math.max(0, depth - 1);
        if (depth === 0) handler({ payload: { type: "leave" } });
      };
      const onDrop = (e: DragEvent) => {
        e.preventDefault();
        depth = 0;
        const paths = [...(e.dataTransfer?.files ?? [])].map(pathOf).filter(Boolean);
        handler({ payload: { type: "drop", paths } });
      };
      window.addEventListener("dragenter", onEnter);
      window.addEventListener("dragover", onOver);
      window.addEventListener("dragleave", onLeave);
      window.addEventListener("drop", onDrop);
      return () => {
        window.removeEventListener("dragenter", onEnter);
        window.removeEventListener("dragover", onOver);
        window.removeEventListener("dragleave", onLeave);
        window.removeEventListener("drop", onDrop);
      };
    },
  };
}
