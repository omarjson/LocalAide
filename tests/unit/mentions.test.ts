import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChatThread, ContextFileHit, ModelChoice, Skill } from "../../src/lib/api/bindings.ts";
import { mentionItems, mentionTrigger, MENTION_KIND_LABELS } from "../../src/lib/mentions.ts";

const model = (key: string, name: string, provider = "OpenAI"): ModelChoice => ({
  key,
  provider_id: provider,
  provider_label: provider,
  model: name.toLowerCase(),
  name,
  local: false,
  reasoning: false,
  vision: false,
  tools: false,
  context: null,
  efforts: [],
});
const skill = (name: string): Skill => ({ name, path: `/skills/${name}.md`, description: `${name} skill`, body: `do ${name}`, tags: [] });
const file = (path: string): ContextFileHit => ({ path, bytes: 10 });
const thread = (id: string, title: string): ChatThread => ({ id, title, created_at: 1, updated_at: 1, message_count: 3 });

test("mention trigger: @ at the start or after whitespace, up to the cursor", () => {
  assert.deepEqual(mentionTrigger("hello @mod", 10), { start: 6, query: "mod" });
  assert.deepEqual(mentionTrigger("@", 1), { start: 0, query: "" });
  assert.equal(mentionTrigger("mail@example.com", 16), null);
  assert.deepEqual(mentionTrigger("hello @mod there", 10), { start: 6, query: "mod" });
  assert.equal(mentionTrigger("hello @mod\nnext", 11), null);
  assert.equal(mentionTrigger("no mention here", 15), null);
});

test("mention items: grouped by kind, best match first, capped per kind", () => {
  const items = mentionItems("g", {
    models: [model("a", "GPT-5"), model("b", "Grok"), model("c", "Claude")],
    skills: [skill("git"), skill("grep")],
    files: [file("notes/grocery.md"), file("src/g.ts")],
    threads: [thread("t1", "Grocery planning"), thread("t2", "Other")],
  });
  assert.deepEqual(
    items.map((i) => `${i.kind}:${i.label}`),
    ["model:GPT-5", "model:Grok", "skill:/git", "skill:/grep", "path:grocery.md", "path:g.ts", "thread:Grocery planning"],
  );
  assert.equal(MENTION_KIND_LABELS.model, "Models");
});

test("mention items: an empty query lists a few of each kind", () => {
  const items = mentionItems("", {
    models: [model("a", "A"), model("b", "B")],
    skills: [skill("s")],
    files: [],
    threads: [thread("t1", "T")],
  });
  assert.equal(items.length, 4);
});
