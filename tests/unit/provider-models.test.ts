// A saved server provider lists its models through GET /models.
import assert from "node:assert/strict";
import { test } from "node:test";
import { listProviderModels, parseModelList } from "../../electron/services/cloud.mjs";

test("parseModelList reads the OpenAI shape", () => {
  const out = parseModelList({ data: [{ id: "a", owned_by: "me" }, { id: "b:free" }] });
  assert.deepEqual(out.map((m: { id: string }) => m.id), ["a", "b:free"]);
  assert.equal(out[1].free, true);
});

test("parseModelList reads the llama.cpp and Ollama shape and bare arrays", () => {
  assert.deepEqual(parseModelList({ models: [{ name: "x.gguf", model: "x.gguf" }] }).map((m: { id: string }) => m.id), ["x.gguf"]);
  assert.deepEqual(parseModelList([{ id: "q" }, "r"]).map((m: { id: string }) => m.id), ["q", "r"]);
  assert.deepEqual(parseModelList(null), []);
  assert.deepEqual(parseModelList({ data: [{}] }), []);
});

test("listProviderModels falls back to /v1/models for a server saved without /v1", async () => {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    asked.push(url);
    if (url.endsWith("/v1/models")) return new Response(JSON.stringify({ data: [{ id: "qwen" }] }), { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  try {
    const out = await listProviderModels({ base_url: "http://127.0.0.1:8080" });
    assert.deepEqual(out.map((m: { id: string }) => m.id), ["qwen"]);
    assert.deepEqual(asked, ["http://127.0.0.1:8080/models", "http://127.0.0.1:8080/v1/models"]);
  } finally {
    globalThis.fetch = real;
  }
});

test("listProviderModels keeps the first error when no path works", async () => {
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response("no", { status: 401 })) as typeof fetch;
  try {
    await assert.rejects(listProviderModels({ base_url: "http://127.0.0.1:8080/v1" }), /did not accept the key/);
  } finally {
    globalThis.fetch = real;
  }
});
