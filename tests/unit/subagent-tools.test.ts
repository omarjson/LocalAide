// Regression tests for the Dec 2 Mac finding: a sub-agent spawned from the
// main chat could not browse the web or do any basic helping — runSubagent
// called complete() with `tools: []` and a single shot, so it physically
// could not search, fetch, or read files. The fix gives it read-only tools
// (web_search, read_url, recall, read_file, list_files) and a bounded loop
// that runs each call and feeds the result back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { runSubagent } from "../../electron/services/chat.mjs";
import { listSubagents } from "../../electron/services/subagents.mjs";
import { subagentTools, toolsFor } from "../../electron/services/toolSpecs.mjs";

test("subagentTools: read-only web + notes + files, never writes or nesting", () => {
  const names = subagentTools();
  for (const name of ["web_search", "read_url", "recall", "read_file", "list_files"]) {
    assert.ok(names.includes(name), `sub-agent should get ${name}`);
  }
  for (const name of ["write_file", "save_note", "run_command", "subagent", "learn_skill", "ask_user", "todo_write"]) {
    assert.ok(!names.includes(name), `sub-agent must not get ${name}`);
  }
});

test("subagentTools: recall follows the memory setting", () => {
  assert.ok(!subagentTools({ useRecall: false }).includes("recall"));
});

test("toolsFor readOnly: file reads stay, file writes go", () => {
  const names = toolsFor({ useFiles: true, readOnly: true });
  assert.ok(names.includes("read_file"));
  assert.ok(names.includes("list_files"));
  assert.ok(!names.includes("write_file"));
  assert.ok(!names.includes("save_note"));
  // Without readOnly the same call still offers the writes (no regression).
  const full = toolsFor({ useFiles: true });
  assert.ok(full.includes("write_file"));
  assert.ok(full.includes("save_note"));
});

const target = { url: "http://127.0.0.1:9/unused", bearer: null, model: "test-model" };
const events = [];
const emit = (event) => events.push(event);

test("runSubagent loop: runs the web search and feeds the result back", async () => {
  events.length = 0;
  const completeCalls = [];
  const runToolCalls = [];
  const stubComplete = async (_url, { body }) => {
    completeCalls.push(body);
    if (completeCalls.length === 1) {
      return {
        content: "I will search for that.",
        toolCalls: [{ id: "c1", name: "web_search", arguments: JSON.stringify({ query: "localaide release" }) }],
        usage: { prompt: 10, completion: 5 },
      };
    }
    return { content: "Found: LocalAide 0.2.6 is out.", toolCalls: [], usage: { prompt: 40, completion: 12 } };
  };
  const stubRunTool = async (name, args) => {
    runToolCalls.push([name, args]);
    return { ok: true, summary: "2 results", output: "[1] LocalAide 0.2.6\nhttps://example.com\nThe release notes." };
  };

  const out = await runSubagent(
    target,
    { id: "call_loop_1" },
    { title: "Research", task: "Find the latest LocalAide release" },
    emit,
    undefined,
    null,
    { complete: stubComplete, runTool: stubRunTool },
  );

  assert.equal(out.ok, true);
  assert.equal(out.output, "Found: LocalAide 0.2.6 is out.");
  // The search actually ran, with the model's query.
  assert.deepEqual(runToolCalls, [["web_search", { query: "localaide release" }]]);
  // The first completion was offered the web_search tool...
  const offered = completeCalls[0].tools.map((t) => t.function.name);
  assert.ok(offered.includes("web_search"), "sub-agent must be offered web_search");
  assert.ok(offered.includes("read_url"));
  // ...and the second saw the search result as a tool message.
  const secondMessages = completeCalls[1].messages;
  const toolMsg = secondMessages.find((m) => m.role === "tool");
  assert.ok(toolMsg, "second round must get the tool result");
  assert.match(toolMsg.content, /LocalAide 0\.2\.6/);
  // Progress was reported and the registry row finished.
  assert.ok(events.some((e) => e.type === "subagent_step"));
  const row = listSubagents().find((r) => r.id === "call_loop_1");
  assert.equal(row?.status, "done");
  assert.equal(row?.output, "Found: LocalAide 0.2.6 is out.");
});

test("runSubagent loop: a write tool the model hallucinates is refused, never run", async () => {
  const completeCalls = [];
  const runToolCalls = [];
  const stubComplete = async (_url, { body }) => {
    completeCalls.push(body);
    if (completeCalls.length === 1) {
      return {
        content: "",
        toolCalls: [{ id: "c1", name: "write_file", arguments: JSON.stringify({ path: "x.txt", content: "hi" }) }],
        usage: { prompt: 10, completion: 5 },
      };
    }
    return { content: "I cannot write files, so I stopped.", toolCalls: [], usage: { prompt: 20, completion: 8 } };
  };
  const stubRunTool = async (name, args) => {
    runToolCalls.push([name, args]);
    return { ok: true, summary: "wrote", output: "wrote" };
  };

  const out = await runSubagent(
    target,
    { id: "call_refuse_1" },
    { title: "Write", task: "Write x.txt" },
    emit,
    undefined,
    null,
    { complete: stubComplete, runTool: stubRunTool },
  );

  assert.equal(runToolCalls.length, 0, "no tool must run for a refused call");
  const toolMsg = completeCalls[1].messages.find((m) => m.role === "tool");
  assert.match(toolMsg.content, /not available to a sub-agent/);
  assert.equal(out.output, "I cannot write files, so I stopped.");
});

test("runSubagent loop: a model that keeps calling tools stops at the step cap, then reports without tools", async () => {
  const bodies = [];
  let runToolCalls = 0;
  const stubComplete = async (_url, { body }) => {
    bodies.push(body);
    // The last request is offered no tools; it writes the report.
    if (!body.tools?.length) return { content: "Report: found 10 results.", toolCalls: [], usage: { prompt: 5, completion: 5 } };
    return {
      content: "",
      toolCalls: [{ id: `c${bodies.length}`, name: "web_search", arguments: JSON.stringify({ query: "more" }) }],
      usage: { prompt: 5, completion: 5 },
    };
  };
  const stubRunTool = async () => {
    runToolCalls += 1;
    return { ok: true, summary: "1 result", output: "result" };
  };

  const out = await runSubagent(
    target,
    { id: "call_cap_1" },
    { title: "Loop", task: "Keep searching forever" },
    emit,
    undefined,
    null,
    { complete: stubComplete, runTool: stubRunTool },
  );

  assert.equal(bodies.length, 11, "10 tool rounds plus one report round");
  assert.equal(runToolCalls, 10);
  assert.equal(bodies.at(-1).tools, undefined, "the report round offers no tools");
  assert.equal(out.ok, true);
  assert.equal(out.output, "Report: found 10 results.");
});
