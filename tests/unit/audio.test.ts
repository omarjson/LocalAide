import assert from "node:assert/strict";
import { test } from "node:test";
import { bytesToBase64, concat, downsample, encodeWav, level, SILENCE_PEAK, toInt16, wavPeak } from "../../src/lib/audio.ts";

test("48 kHz audio becomes 16 kHz with the same shape", () => {
  const input = new Float32Array(48_000).map((_, i) => Math.sin((2 * Math.PI * 440 * i) / 48_000));
  const out = downsample(input, 48_000);
  assert.equal(out.length, 16_000);
  assert.ok(Math.max(...out) > 0.9 && Math.min(...out) < -0.9);
  assert.equal(downsample(new Float32Array(10), 16_000).length, 10);
});

test("samples clip to 16-bit", () => {
  assert.deepEqual([...toInt16(new Float32Array([0, 1, -1, 2, -2]))], [0, 32767, -32768, 32767, -32768]);
});

test("the WAV header is what the backend checks", () => {
  const wav = encodeWav(new Int16Array([1, -1, 2]));
  const v = new DataView(wav.buffer);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), "WAVE");
  assert.equal(v.getUint16(20, true), 1, "PCM");
  assert.equal(v.getUint16(22, true), 1, "mono");
  assert.equal(v.getUint32(24, true), 16_000);
  assert.equal(v.getUint16(34, true), 16);
  assert.equal(v.getUint32(40, true), 6);
  assert.equal(wav.length, 50);
});

test("base64 matches Node's encoder, also for large recordings", () => {
  const bytes = new Uint8Array(200_000).map((_, i) => (i * 7) % 256);
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString("base64"));
});

test("levels and joining", () => {
  assert.equal(level(new Float32Array(100)), 0);
  assert.ok(level(new Float32Array(100).fill(0.5)) > 0.9);
  assert.deepEqual([...concat([new Int16Array([1, 2]), new Int16Array([3])])], [1, 2, 3]);
});

test("wavPeak hears speech and silence", () => {
  // One second of digital silence: the peak is exactly 0.
  assert.equal(wavPeak(encodeWav(new Int16Array(16_000))), 0);
  // One loud sample in an otherwise silent second: the peak is that sample.
  const loud = new Int16Array(16_000);
  loud[8000] = 16_384;
  assert.equal(wavPeak(encodeWav(loud)), 0.5);
  // Speech-like levels are far above the silence threshold.
  const speech = new Int16Array(16_000).map((_, i) => Math.round(Math.sin((2 * Math.PI * 220 * i) / 16_000) * 8000));
  assert.ok(wavPeak(encodeWav(speech)) > 0.2);
  // A malformed recording has no audio, not an error.
  assert.equal(wavPeak(new Uint8Array(10)), 0);
  assert.ok(0.2 > SILENCE_PEAK && SILENCE_PEAK > 0);
});

import { micErrorMessage, withTimeout } from "../../src/lib/audio.ts";

test("micErrorMessage gives a plain sentence for each failure", () => {
  assert.match(micErrorMessage(Object.assign(new Error("x"), { name: "NotAllowedError" })), /System Settings/);
  assert.match(micErrorMessage(Object.assign(new Error("x"), { name: "NotFoundError" })), /No microphone/);
  assert.match(micErrorMessage(Object.assign(new Error("x"), { name: "NotReadableError" })), /busy/);
  assert.match(micErrorMessage(Object.assign(new Error("x"), { name: "NotSupportedError" })), /cannot use a microphone/);
  assert.match(micErrorMessage(new Error("odd")), /odd/);
});

test("withTimeout rejects a promise that never settles", async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 10, new Error("late")), /late/);
  assert.equal(await withTimeout(Promise.resolve(5), 50, new Error("late")), 5);
});
