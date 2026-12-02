// Voice input, Dec 2: the Mac build reported "No speech was heard" for
// every recording, while the local engine and model were never checked
// before the engine ran. Two defects stacked:
//   1. transcribeLocal checked the engine binary but never the model
//      files — with the engine present and the model missing, sherpa
//      exited with a cryptic error and no text;
//   2. nothing distinguished a missing download from a silent mic.
// A fake engine (a shell script that prints one JSON line) stands in for
// sherpa-onnx here; the app home is a temp dir.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "localaide-voice-model-"));
process.env.LOCALAIDE_HOME = home;
fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ voice: { model: "stt-whisper-tiny" } }));

// The pinned engine path transcribeLocal looks for.
const engineDir = path.join(home, "tools", "sherpa-onnx-2.0.2", "bin");
fs.mkdirSync(engineDir, { recursive: true });
const engine = path.join(engineDir, "sherpa-onnx-offline");
fs.writeFileSync(engine, "#!/bin/sh\necho '{\"text\": \"hello world\"}'\n");
fs.chmodSync(engine, 0o755);

const { encodeWav } = await import("../../src/lib/audio.ts");
const voice = await import("../../electron/services/voice.mjs");

// One second of silence: a valid WAV the backend accepts.
const wav = () => Buffer.from(encodeWav(new Int16Array(16_000))).toString("base64");

test("transcribeLocal refuses a missing voice model before starting the engine", async () => {
  await assert.rejects(voice.transcribe(wav()), (e: any) => {
    assert.equal(e.code, "VOICE_MODEL_MISSING");
    assert.match(e.message, /stt-whisper-tiny is not downloaded yet/);
    return true;
  });
});

test("transcribeLocal runs when the engine and the model files exist", async () => {
  const modelsDir = path.join(home, "models");
  fs.mkdirSync(modelsDir, { recursive: true });
  for (const part of ["encoder.onnx", "decoder.onnx", "tokens.txt"]) {
    fs.writeFileSync(path.join(modelsDir, `stt-whisper-tiny.${part}`), "");
  }
  const out = await voice.transcribe(wav());
  assert.equal(out.text, "hello world");
  assert.equal(out.online, false);
});

test("modelFiles lists only the paths the engine arguments point at", () => {
  const dir = "/x/models";
  const files = voice.modelFiles(
    [`--whisper-encoder=${dir}/a.encoder.onnx`, "--whisper-decoder=" + `${dir}/a.decoder.onnx`, `--tokens=${dir}/a.tokens.txt`, "--model-type=whisper"],
    dir,
  );
  assert.deepEqual(files, [`${dir}/a.encoder.onnx`, `${dir}/a.decoder.onnx`, `${dir}/a.tokens.txt`]);
});
