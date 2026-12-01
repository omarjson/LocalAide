// Regression test for the Dec 1 Linux finding (second engine bug):
// after the untar fix, the engine downloaded and extracted fine, but
// selecting a model still failed — "The model engine stopped while
// loading", engine.log: "llama-server: error while loading shared
// libraries: libllama-server-impl.so: cannot open shared object file".
// ensureEngine copied only the llama-server binary up out of the
// archive's root folder (tools/llama.cpp-b12359/llama-b12359/), leaving
// all 38 .so files behind. The binary has RUNPATH $ORIGIN, so it only
// looks for its libraries in its own folder. The libraries must be
// copied next to the flattened binary.
import assert from "node:assert/strict";
import fs from "node:fs";
import { register } from "node:module";
import path from "node:path";
import { test } from "node:test";

register(new URL("../../electron/electron-stub-loader.mjs", import.meta.url));

const { copyEngineLibraries, isEngineLibrary } = await import("../../electron/services/download.mjs");

test("isEngineLibrary matches shared libraries on every platform", () => {
  assert.equal(isEngineLibrary("libllama-server-impl.so"), true);
  assert.equal(isEngineLibrary("libllama.so.1.0.0"), true);
  assert.equal(isEngineLibrary("libggml-base.so.1"), true);
  assert.equal(isEngineLibrary("libllama.dylib"), true);
  assert.equal(isEngineLibrary("llama.dll"), true);
  assert.equal(isEngineLibrary("llama-server"), false);
  assert.equal(isEngineLibrary("LICENSE"), false);
  assert.equal(isEngineLibrary("ggml-rpc-server"), false);
});

test("copyEngineLibraries copies only the libraries next to the binary", () => {
  const tmp = fs.mkdtempSync(path.join(process.cwd(), ".tmp-enginelibs-"));
  try {
    const nested = path.join(tmp, "llama-b12359");
    fs.mkdirSync(nested);
    // A fake archive root folder, as untar leaves it.
    fs.writeFileSync(path.join(nested, "llama-server"), "binary");
    fs.writeFileSync(path.join(nested, "libllama-server-impl.so"), "lib");
    fs.writeFileSync(path.join(nested, "libllama.so.1.0.0"), "lib");
    fs.writeFileSync(path.join(nested, "libggml-base.so.1"), "lib");
    fs.writeFileSync(path.join(nested, "LICENSE"), "license");
    fs.writeFileSync(path.join(nested, "ggml-rpc-server"), "other binary");

    const copied = copyEngineLibraries(tmp, "llama-b12359");
    assert.equal(copied, 3);
    assert.equal(fs.readFileSync(path.join(tmp, "libllama-server-impl.so"), "utf8"), "lib");
    assert.equal(fs.readFileSync(path.join(tmp, "libllama.so.1.0.0"), "utf8"), "lib");
    assert.equal(fs.readFileSync(path.join(tmp, "libggml-base.so.1"), "utf8"), "lib");
    // Non-libraries stay in the root folder only.
    assert.equal(fs.existsSync(path.join(tmp, "LICENSE")), false);
    assert.equal(fs.existsSync(path.join(tmp, "ggml-rpc-server")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("copyEngineLibraries is a no-op when the root folder is missing", () => {
  const tmp = fs.mkdtempSync(path.join(process.cwd(), ".tmp-enginelibs-"));
  try {
    assert.equal(copyEngineLibraries(tmp, "llama-b12359"), 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
