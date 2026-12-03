// 0.2.7: sub-agents that really work (parallel, web-gated, cited, never
// stuck "running"), web search and page reading that fall back instead of
// failing, the hardened read-only check, the stream reader's edge cases,
// the download chunk race and the automation schedule.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { citationCounter, makeGate, mapLimit, runSubagent, subagentSystemPrompt } from "../../electron/services/chat.mjs";
import { listSubagents } from "../../electron/services/subagents.mjs";
import { TOOLS, subagentTools } from "../../electron/services/toolSpecs.mjs";
import { looksReadOnly } from "../../electron/services/tools.mjs";
import {
  autoSearchOrder,
  decodeEntities,
  htmlToText,
  isPrivateV6,
  normalizeResultUrl,
  parseDdgHtml,
  parseFirecrawlSearchJson,
  parseJinaResponse,
  resolveDdgHref,
  searchWeb,
  validateCrawlUrl,
} from "../../electron/services/websearch.mjs";
import { readStream, ToolCallAccumulator } from "../../electron/services/stream.mjs";
import { downloadAtomic } from "../../electron/services/download.mjs";
import { dueAutomations, nextDueAt } from "../../electron/services/automations.mjs";
import { downloadRowStatus } from "../../src/lib/modelDownload.ts";

const target = { url: "http://127.0.0.1:9/unused", bearer: null, model: "test-model" };

// ---- Sub-agents ------------------------------------------------------------

test("the subagent tool is in the 'subagent' group the UI looks for", () => {
  assert.equal(TOOLS.subagent.group, "subagent");
});

test("subagentTools: no web tools when the chat's Web switch is off", () => {
  const names = subagentTools({ useWeb: false });
  assert.ok(!names.includes("web_search"));
  assert.ok(!names.includes("read_url"));
  assert.ok(names.includes("read_file"));
  assert.match(subagentSystemPrompt({ web: false }), /Web access is off/);
  assert.doesNotMatch(subagentSystemPrompt({ web: true }), /Web access is off/);
});

test("runSubagent runs one step's tool calls side by side and keeps their order", async () => {
  let active = 0;
  let peak = 0;
  let round = 0;
  const seenMessages = [];
  const stubComplete = async (_url, { body }) => {
    round += 1;
    seenMessages.push(body.messages);
    if (round === 1) {
      return {
        content: "",
        toolCalls: [
          { id: "a", name: "web_search", arguments: JSON.stringify({ query: "one" }) },
          { id: "b", name: "web_search", arguments: JSON.stringify({ query: "two" }) },
          { id: "c", name: "read_url", arguments: JSON.stringify({ url: "https://example.com" }) },
        ],
        usage: { prompt: 1, completion: 1 },
      };
    }
    return { content: "Done [1][2][3].", toolCalls: [], usage: { prompt: 1, completion: 1 } };
  };
  const stubRunTool = async (name, args, opts) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 30));
    active -= 1;
    const first = opts.claimCitations(1);
    return {
      ok: true,
      summary: "ok",
      output: `[${first}] ${name} ${args.query ?? args.url}`,
      citations: [{ index: first, source: `https://x/${first}`, title: "t", snippet: "", score: 0 }],
    };
  };
  const events = [];
  const claim = citationCounter();
  const out = await runSubagent(target, { id: "par_1" }, { title: "Par", task: "Look up three things" }, (e) => events.push(e), undefined, null, {
    complete: stubComplete,
    runTool: stubRunTool,
    claimCitations: claim,
    cwdRoot: "/tmp/somewhere",
  });
  assert.equal(out.ok, true);
  assert.ok(peak >= 2, `tool calls should overlap (peak ${peak})`);
  const toolMessages = seenMessages[1].filter((m) => m.role === "tool");
  assert.deepEqual(toolMessages.map((m) => m.tool_call_id), ["a", "b", "c"]);
  const indexes = events.filter((e) => e.type === "citation").map((e) => e.payload.index).sort();
  assert.deepEqual(indexes, [1, 2, 3], "every source gets its own number");
  assert.equal(claim(0), 4, "the parent's counter moved past the subagent's sources");
});

test("runSubagent passes the chat's folder to file tools", async () => {
  let seenCwd = null;
  let n = 0;
  await runSubagent(target, { id: "cwd_1" }, { title: "Files", task: "Read a file" }, () => {}, undefined, null, {
    complete: async () => {
      n += 1;
      return n === 1
        ? { content: "", toolCalls: [{ id: "f", name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) }], usage: {} }
        : { content: "ok", toolCalls: [], usage: {} };
    },
    runTool: async (_name, _args, opts) => {
      seenCwd = opts.cwdRoot;
      return { ok: true, summary: "a.txt", output: "hello" };
    },
    cwdRoot: "/projects/x",
  });
  assert.equal(seenCwd, "/projects/x");
});

test("runSubagent: a model failure finishes the row as failed instead of leaving it running", async () => {
  const out = await runSubagent(target, { id: "fail_1" }, { title: "Broken", task: "Anything" }, () => {}, undefined, null, {
    complete: async () => {
      throw new Error("model went away");
    },
    runTool: async () => ({ ok: true, summary: "", output: "" }),
  });
  assert.equal(out.ok, false);
  assert.match(out.output, /model went away/);
  const row = listSubagents().find((r) => r.id === "fail_1");
  assert.equal(row?.status, "failed");
});

test("runSubagent: an empty task fails at once without calling the model", async () => {
  let called = false;
  const out = await runSubagent(target, { id: "empty_1" }, { title: "Nothing", task: "  " }, () => {}, undefined, null, {
    complete: async () => {
      called = true;
      return { content: "", toolCalls: [], usage: {} };
    },
  });
  assert.equal(out.ok, false);
  assert.equal(called, false);
});

test("makeGate runs at most N jobs at once; mapLimit keeps the order", async () => {
  const gate = makeGate(2);
  let active = 0;
  let peak = 0;
  const job = async () => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 10));
    active -= 1;
  };
  await Promise.all([gate(job), gate(job), gate(job), gate(job), gate(job)]);
  assert.equal(peak, 2);
  const out = await mapLimit([30, 10, 20], 3, async (ms, i) => {
    await new Promise((r) => setTimeout(r, ms));
    return i;
  });
  assert.deepEqual(out, [0, 1, 2]);
});

// ---- Read-only commands ------------------------------------------------------

test("looksReadOnly: plain look-ups run, anything that can write asks", () => {
  for (const cmd of ["ls -la", "git status", "git -C . log --oneline", "git branch -a", "grep -r foo .", "find . -name '*.md'", "cat README.md", "git tag -l"]) {
    assert.equal(looksReadOnly(cmd), true, cmd);
  }
  for (const cmd of [
    "node -e \"require('fs').rmSync('x')\"",
    "python -c 'import shutil'",
    "npm run build",
    "find . -delete",
    "find . -exec rm {} ;",
    "git branch -D main",
    "git -C . reset --hard",
    "git push",
    "ls; rm -rf ~",
    "ls && rm -rf ~",
    "cat a | sh",
    "echo $(rm -rf ~)",
    "echo `rm x`",
    "echo hi > file",
    "env X=1 rm -rf ~",
    "git tag v9",
  ]) {
    assert.equal(looksReadOnly(cmd), false, cmd);
  }
});

// ---- Web search and page reading -------------------------------------------

test("parseDdgHtml keeps the snippet and drops DuckDuckGo's own ad links", () => {
  const html = `
    <table>
      <tr><td><a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa%3Fb%3D1&amp;rut=x" class='result-link'>Example &amp; Co</a></td></tr>
      <tr><td class='result-snippet'>Hello <b>world</b> &#8217;s best</td></tr>
      <tr><td><a href="https://duckduckgo.com/y.js?ad_domain=ads.example" class='result-link'>An ad</a></td></tr>
      <tr><td class='result-snippet'>Buy now</td></tr>
    </table>`;
  const hits = parseDdgHtml(html, 5);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].url, "https://example.com/a?b=1");
  assert.equal(hits[0].title, "Example & Co");
  assert.equal(hits[0].snippet, "Hello world ’s best");
});

test("decodeEntities is one pass and knows numeric entities", () => {
  assert.equal(decodeEntities("&amp;lt;"), "&lt;");
  assert.equal(decodeEntities("&#39;&#x2F;&hellip;"), "'/…");
  assert.equal(resolveDdgHref("https://example.com/plain"), "https://example.com/plain");
  assert.equal(normalizeResultUrl("https://WWW.Example.com/a/#top"), normalizeResultUrl("https://example.com/a"));
});

test("validateCrawlUrl: public IPv6 is allowed, private and mapped addresses are not", () => {
  assert.doesNotThrow(() => validateCrawlUrl("https://[2606:4700:4700::1111]/"));
  for (const url of ["http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://[fd00::1]/", "http://[fe80::1]/", "http://127.0.0.1/", "http://localhost/", "http://192.168.1.2/"]) {
    assert.throws(() => validateCrawlUrl(url), url);
  }
  assert.equal(isPrivateV6("::ffff:7f00:1"), true);
  assert.equal(isPrivateV6("2a00:1450::200e"), false);
});

test("htmlToText keeps the article text, drops scripts and navigation", () => {
  const page = htmlToText(`<html><head><title>My &amp; Page</title><script>evil()</script></head>
    <body><nav>Menu Home About</nav><h1>Heading</h1><p>First paragraph.</p><ul><li>One</li><li>Two</li></ul>
    <style>.x{}</style><footer>Copyright</footer></body></html>`);
  assert.equal(page.title, "My & Page");
  assert.match(page.content, /# Heading/);
  assert.match(page.content, /First paragraph\./);
  assert.match(page.content, /- One\n- Two/);
  assert.doesNotMatch(page.content, /evil|Menu|Copyright|\.x\{\}/);
});

test("parseJinaResponse throws on a Jina error code instead of returning an empty page", () => {
  assert.throws(() => parseJinaResponse(JSON.stringify({ code: 422, readableMessage: "Cannot fetch" }), null, "https://e.com"), /Cannot fetch/);
  const ok = parseJinaResponse(JSON.stringify({ code: 200, data: { title: "T", content: "Body" } }), null, "https://e.com");
  assert.equal(ok.content, "Body");
});

test("parseFirecrawlSearchJson reads the v2 and the v1 shape", () => {
  const v2 = parseFirecrawlSearchJson(JSON.stringify({ data: { web: [{ url: "https://a.com", title: "A" }] } }), 5);
  const v1 = parseFirecrawlSearchJson(JSON.stringify({ data: [{ url: "https://b.com", title: "B" }] }), 5);
  assert.equal(v2[0].url, "https://a.com");
  assert.equal(v1[0].url, "https://b.com");
});

test("Automatic search tries the providers the user set up first", () => {
  assert.deepEqual(autoSearchOrder({ exa_api_key: null, firecrawl_api_key: null, firecrawl_base_url: null }), ["duckduckgo", "exa", "wikipedia"]);
  assert.deepEqual(autoSearchOrder({ exa_api_key: "k", firecrawl_api_key: "f", firecrawl_base_url: null }), ["exa", "firecrawl", "duckduckgo", "wikipedia"]);
});

test("searchWeb refuses an empty query before any network call", async () => {
  await assert.rejects(() => searchWeb("auto", "   ", 5), /Enter something/);
});

// ---- The stream reader -------------------------------------------------------

const streamOf = (text, { chunkSize = 7 } = {}) =>
  new Response(
    new ReadableStream({
      start(controller) {
        const bytes = new TextEncoder().encode(text);
        for (let i = 0; i < bytes.length; i += chunkSize) controller.enqueue(bytes.slice(i, i + chunkSize));
        controller.close();
      },
    }),
  );

const collect = async (response, opts) => {
  const frames = [];
  for await (const frame of readStream(response, opts)) frames.push(frame);
  return frames;
};

test("readStream: one event split over several data: lines is still read", async () => {
  const frames = await collect(streamOf('data: {"choices":[{"delta":\ndata: {"content":"Hi"}}]}\n\ndata: [DONE]\n\n'));
  assert.deepEqual(frames.filter((f) => f.kind === "content").map((f) => f.text), ["Hi"]);
});

test("readStream: CRLF frames and a whole-JSON answer (stream ignored) both work", async () => {
  const crlf = await collect(streamOf('data: {"choices":[{"delta":{"content":"A"}}]}\r\n\r\ndata: {"choices":[{"delta":{"content":"B"}}]}\r\n\r\n'));
  assert.deepEqual(crlf.filter((f) => f.kind === "content").map((f) => f.text), ["A", "B"]);
  const whole = await collect(streamOf('{\n  "choices": [{ "message": { "content": "Whole" }, "finish_reason": "stop" }]\n}\n'));
  assert.deepEqual(whole.filter((f) => f.kind === "content").map((f) => f.text), ["Whole"]);
});

test("readStream: Stop ends the stream with an end frame instead of throwing", async () => {
  const controller = new AbortController();
  let cancelled = false;
  const response = new Response(
    new ReadableStream({
      pull(c) {
        return new Promise((resolve) =>
          setTimeout(() => {
            if (!cancelled) c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"x"}}]}\n\n'));
            resolve();
          }, 5),
        );
      },
      cancel() {
        cancelled = true;
      },
    }),
  );
  const frames = [];
  for await (const frame of readStream(response, { signal: controller.signal })) {
    frames.push(frame);
    if (frames.length === 2) controller.abort();
  }
  assert.equal(frames.at(-1).kind, "end");
});

test("ToolCallAccumulator: whole calls without an index stay separate", () => {
  const acc = new ToolCallAccumulator();
  acc.push({ index: null, id: "x1", name: "web_search", arguments: '{"query":"a"}' });
  acc.push({ index: null, id: "x2", name: "read_url", arguments: '{"url":"https://e.com"}' });
  const list = acc.list();
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((c) => c.name), ["web_search", "read_url"]);
  // Fragments of one indexed call still join up.
  const joined = new ToolCallAccumulator();
  joined.push({ index: 0, id: "y", name: "recall", arguments: '{"que' });
  joined.push({ index: 0, id: null, name: null, arguments: 'ry":"b"}' });
  assert.deepEqual(joined.list(), [{ id: "y", name: "recall", arguments: '{"query":"b"}' }]);
});

// ---- Downloads ---------------------------------------------------------------

test("downloadAtomic keeps every chunk when the network pauses longer than the poll", async () => {
  const parts = [Buffer.alloc(1000, 1), Buffer.alloc(2000, 2), Buffer.alloc(500, 3)];
  const whole = Buffer.concat(parts);
  const sha = createHash("sha256").update(whole).digest("hex");
  const server = http.createServer(async (_req, res) => {
    res.writeHead(200, { "Content-Length": String(whole.length) });
    for (const part of parts) {
      res.write(part);
      await new Promise((r) => setTimeout(r, 450)); // > the 200 ms cancel poll
    }
    res.end();
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "la-dl-"));
  try {
    const dest = path.join(dir, "file.bin");
    await downloadAtomic(`http://127.0.0.1:${port}/f`, dest, whole.length, sha);
    assert.equal(fs.readFileSync(dest).length, whole.length);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("downloadRowStatus: cancelled and failed rows go back to Download", () => {
  assert.equal(downloadRowStatus("cancelled", "installing"), "available");
  assert.equal(downloadRowStatus("failed", "installing"), "available");
});

// ---- Automations ---------------------------------------------------------------

test("automation schedule: every-N, hourly and daily slots", () => {
  const at = (s) => new Date(s).getTime();
  const created = Math.floor(at("2026-12-03T10:00:00") / 1000);
  const every = { kind: "every", interval_minutes: 30, enabled: true, created_at: created, last_run_at: null };
  assert.equal(dueAutomations([every], at("2026-12-03T10:29:00")).length, 0);
  assert.equal(dueAutomations([every], at("2026-12-03T10:31:00")).length, 1);

  const daily = { kind: "daily", hour: 9, minute: 0, enabled: true, created_at: created, last_run_at: null };
  // Created after today's 09:00: the first run is tomorrow, not at once.
  assert.equal(nextDueAt(daily) * 1000, at("2026-12-04T09:00:00"));
  assert.equal(dueAutomations([daily], at("2026-12-03T23:00:00")).length, 0);
  assert.equal(dueAutomations([daily], at("2026-12-04T09:01:00")).length, 1);

  const hourly = { kind: "hourly", minute: 15, enabled: true, created_at: created, last_run_at: null };
  assert.equal(nextDueAt(hourly) * 1000, at("2026-12-03T10:15:00"));

  assert.equal(dueAutomations([{ ...every, enabled: false }], at("2026-12-04T00:00:00")).length, 0);
  assert.equal(dueAutomations([{ kind: "webhook", enabled: true, created_at: 0 }], Date.now()).length, 0);
});
