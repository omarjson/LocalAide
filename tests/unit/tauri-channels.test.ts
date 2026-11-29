// Slice 3: the Tauri channel routing in src/lib/platform/tauri.ts.
//
// Under real Tauri the shell broadcasts streaming frames as
// `localaide:frame` events; the shim subscribes once and routes each frame
// to the Channel that owns its id. These tests drive that path with a fake
// `__TAURI_INTERNALS__` (no bridge, no real backend): a frame the shell
// would emit reaches exactly the channel that asked for it, and ids from
// two windows can never collide.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  Channel,
  deliverFrame,
  getCurrentWindow,
  invoke,
  popoutChat,
  splashClose,
} from "../../src/lib/platform/tauri.ts";

type Globals = {
  __TAURI_INTERNALS__?: {
    invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    transformCallback: (cb: (payload: unknown) => void, once?: boolean) => number;
    unregisterCallback?: (id: number) => void;
    convertFileSrc?: (path: string, protocol?: string) => string;
    metadata?: { currentWindow?: { label?: string } };
  };
  __LOCALAIDE__?: unknown;
};

// One fake runtime for the whole file: the frame subscription is cached
// module-level, so the handler it captured must stay the same fake.
const invokeCalls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
const callbacks = new Map<number, (payload: unknown) => void>();
let callbackSeq = 0;

const fake = {
  invoke: async (cmd: string, args: Record<string, unknown> = {}) => {
    invokeCalls.push({ cmd, args });
    if (cmd === "plugin:event|listen") return 1;
    if (cmd === "chat_stream") return "job-1";
    return null;
  },
  transformCallback: (cb: (payload: unknown) => void) => {
    const id = ++callbackSeq;
    callbacks.set(id, cb);
    return id;
  },
  metadata: { currentWindow: { label: "main" } },
};
(globalThis as unknown as Globals).__TAURI_INTERNALS__ = fake;

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The `localaide:frame` listener the shim registered, as the runtime
    would call it when the shell emits a frame. */
function emitFrame(channelId: number, message: unknown) {
  assert.equal(callbacks.size, 1, "exactly one frame listener should be registered");
  const [handler] = [...callbacks.values()];
  handler({
    event: "localaide:frame",
    id: 1,
    payload: { type: "frame", channelId, message },
  });
}

test("channel: frames route to the channel that owns the id, and no other", async () => {
  const seenA: unknown[] = [];
  const seenB: unknown[] = [];
  const channelA = new Channel<unknown>((message) => seenA.push(message));
  const channelB = new Channel<unknown>((message) => seenB.push(message));
  assert.notEqual(channelA.id, channelB.id, "two channels share an id");

  // The invoke carries the channel; the shim subscribes to frames first.
  await invoke("chat_stream", { req: {}, channel: channelA });
  assert.ok(
    invokeCalls.some((c) => c.cmd === "plugin:event|listen"),
    "no localaide:frame subscription before the streaming invoke",
  );

  emitFrame(channelA.id, { type: "token", payload: { token: "hello" } });
  emitFrame(channelB.id, { type: "token", payload: { token: "other window" } });
  assert.deepEqual(seenA, [{ type: "token", payload: { token: "hello" } }]);
  assert.deepEqual(seenB, [{ type: "token", payload: { token: "other window" } }]);

  // A frame for a channel nobody owns is dropped, not an error.
  emitFrame(999_999_999, { type: "token", payload: { token: "lost" } });
  assert.equal(seenA.length, 1);
  assert.equal(seenB.length, 1);
});

test("channel: ids come from a random per-page-load base, not 1, 2, 3", () => {
  // The real runtime's transformCallback ids restart at the same value in
  // every webview; a pop-out window reusing 1, 2, 3 would steal the main
  // window's frames. A random base makes that impossible.
  const channel = new Channel<unknown>();
  assert.ok(channel.id > 1000, `channel id ${channel.id} looks like a per-webview sequence`);
});

test("channel: out-of-order frames are delivered in order", async () => {
  const seen: unknown[] = [];
  const channel = new Channel<unknown>((message) => seen.push(message));
  await invoke("chat_stream", { req: {}, channel });
  // Indexed frames (the preview's route) arrive out of order: the channel
  // holds 1 until 0 arrives, then delivers both in order.
  deliverFrame(channel.id, { index: 1, message: "second" });
  assert.deepEqual(seen, []);
  deliverFrame(channel.id, { index: 0, message: "first" });
  assert.deepEqual(seen, ["first", "second"]);
});

test("deliverFrame: routes to a locally registered channel (preview path)", () => {
  const seen: unknown[] = [];
  const channel = new Channel<unknown>((message) => seen.push(message));
  deliverFrame(channel.id, { message: "direct" });
  assert.deepEqual(seen, ["direct"]);
  assert.doesNotThrow(() => deliverFrame(123_456_789, { message: "nobody" }));
});

test("popoutChat: invokes window_popout under real Tauri", async () => {
  invokeCalls.length = 0;
  popoutChat("thread-9");
  await tick();
  assert.ok(
    invokeCalls.some((c) => c.cmd === "window_popout" && (c.args as { threadId?: string }).threadId === "thread-9"),
    `window_popout was not invoked: ${JSON.stringify(invokeCalls)}`,
  );
});

test("splashClose: invokes splash_close under real Tauri", async () => {
  invokeCalls.length = 0;
  splashClose();
  await tick();
  assert.ok(
    invokeCalls.some((c) => c.cmd === "splash_close"),
    `splash_close was not invoked: ${JSON.stringify(invokeCalls)}`,
  );
});

test("getCurrentWindow: uses the webview's own label, not always main", async () => {
  (globalThis as unknown as Globals).__TAURI_INTERNALS__!.metadata = {
    currentWindow: { label: "popout-abc" },
  };
  const win = getCurrentWindow();
  assert.equal(win.label, "popout-abc");
  invokeCalls.length = 0;
  await win.minimize();
  assert.ok(
    invokeCalls.some(
      (c) => c.cmd === "plugin:window|minimize" && (c.args as { label?: string }).label === "popout-abc",
    ),
    `minimize went to the wrong window: ${JSON.stringify(invokeCalls)}`,
  );
});
