// Round 3: Gemini live transcription must send JSON-wrapped audio, never raw
// binary PCM (Google answered "Invalid JSON payload received. Parsing
// terminated before end of input."), and rejections must read cleanly.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-gemini-"));
process.env.LOCALAIDE_HOME = home;
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ voice: { keys: { gemini: "test-key" } } }));

const voice = await import("../../electron/services/voice.mjs");

class FakeSocket {
  static last: FakeSocket;
  readyState = 0;
  sent: unknown[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((e: { reason?: string }) => void) | null = null;
  constructor() {
    FakeSocket.last = this;
  }
  send(d: unknown) {
    this.sent.push(d);
  }
  close() {
    this.readyState = 3;
  }
}

test("live Gemini audio is always a JSON envelope, even when pushed early", async () => {
  (globalThis as any).WebSocket = FakeSocket;
  const events: any[] = [];
  const id = voice.liveStart("gemini", "gemini-live-test", "ch", (e: unknown) => events.push(e));
  await new Promise((r) => setTimeout(r, 20));
  const ws = FakeSocket.last;
  const pcm = Buffer.from([0x34, 0x32, 0x2d, 0x30, 0x2a, 0x21, 0xff, 0xfe, 0x5e, 0x00]);
  assert.equal(voice.livePush(id, pcm), true); // before the socket opens
  ws.readyState = 1;
  ws.onopen!();
  assert.equal(ws.sent.length, 1, "only the setup message so far");
  ws.onmessage!({ data: JSON.stringify({ setupComplete: {} }) });
  assert.equal(voice.livePush(id, pcm), true); // after setup
  const audio = ws.sent.slice(1);
  assert.equal(audio.length, 2, "queued and live audio both sent");
  for (const m of audio) {
    assert.equal(typeof m, "string", "never a binary frame");
    const v = JSON.parse(m as string);
    assert.equal(v.realtimeInput.audio.data, pcm.toString("base64"));
    assert.equal(v.realtimeInput.audio.mimeType, "audio/pcm;rate=16000");
  }
  voice.liveStop(id);
});

test("provider rejections read as one clean line with provider and model", () => {
  const garbled = 'Invalid JSON payload received. Parsing terminated before end of input.\u0000\u0001 42-0*!\ufffd^';
  const msg = voice.providerFailure("Google Gemini", "gemini-flash-latest", garbled);
  assert.match(msg, /^Google Gemini \(gemini-flash-latest\) rejected the request: Invalid JSON payload/);
  assert.doesNotMatch(msg, /42-0|\u0000|\ufffd/);
  const json = JSON.stringify({ error: { message: "API key not valid." } });
  assert.match(voice.providerFailure("Google Gemini", "m", json), /API key not valid\./);
});
