// Sidecar smoke test: boots electron/sidecar.mjs as a child process and
// drives real commands through its HTTP interface, then shuts it down.
//
// Hermetic: LOCALAIDE_HOME points at a fresh temp dir, so no real user data
// under ~/.aiassistant is read or written. Plain `node`, no dependencies.
//
// Run: `node scripts/smoke-sidecar.mjs` (also wired into `pnpm run smoke`).

import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SIDECAR = path.join(ROOT, "electron", "sidecar.mjs");
const PKG = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));

const failures = [];
const check = (name, cond, detail = "") => {
  if (cond) {
    console.log(`PASS: ${name}`);
  } else {
    console.error(`FAIL: ${name}${detail ? ` — ${detail}` : ""}`);
    failures.push(name);
  }
};

const home = await mkdtemp(path.join(tmpdir(), "la-sidecar-smoke-"));
const child = spawn(process.execPath, [SIDECAR], {
  env: { ...process.env, LOCALAIDE_HOME: home, LOCALAIDE_SIDECAR_FAULTS: "1" },
  stdio: ["ignore", "pipe", "pipe"],
});

let stderr = "";
child.stderr.on("data", (c) => {
  stderr += c.toString();
});

const exitPromise = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));

/** Waits for the ready line on stdout; rejects on timeout / early exit. */
const port = await new Promise((resolve, reject) => {
  let stdout = "";
  const timer = setTimeout(() => reject(new Error(`sidecar did not become ready in 60s.\nstdout: ${stdout}\nstderr: ${stderr}`)), 60_000);
  child.stdout.on("data", (c) => {
    stdout += c.toString();
    const line = stdout.split("\n").find((l) => l.startsWith("LOCALAIDE_SIDECAR_READY "));
    if (line) {
      clearTimeout(timer);
      try {
        resolve(JSON.parse(line.slice("LOCALAIDE_SIDECAR_READY ".length)).port);
      } catch (e) {
        reject(new Error(`unparseable ready line: ${line}`));
      }
    }
  });
  exitPromise.then(({ code, signal }) => {
    clearTimeout(timer);
    reject(new Error(`sidecar exited early (code ${code}, signal ${signal}).\nstderr: ${stderr}`));
  });
});
console.log(`PASS: sidecar ready on 127.0.0.1:${port} (pid ${child.pid})`);

const base = `http://127.0.0.1:${port}`;
const invoke = async (cmd, args = {}) => {
  const res = await fetch(`${base}/invoke`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd, args }),
  });
  if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${cmd}`);
  return res.json();
};

try {
  // Health + version: the sidecar reports the same version the commands do.
  const health = await (await fetch(`${base}/health`)).json();
  check("health ok + version matches package.json", health.ok === true && health.version === PKG.version, JSON.stringify(health));

  // Config read through the real dispatch.
  const cfg = await invoke("config_load");
  check(
    "config_load returns the config DTO",
    cfg.ok === true && Array.isArray(cfg.result?.selected_models) && typeof cfg.result?.setup_complete === "boolean",
    JSON.stringify(cfg),
  );

  // A real service call: system probe reads RAM/CPU/GPU, no Electron needed.
  const probe = await invoke("system_probe");
  check(
    "system_probe returns real machine figures",
    probe.ok === true && Number.isInteger(probe.result?.cpu_cores) && probe.result.cpu_cores >= 1 && probe.result.total_ram_gb > 0,
    JSON.stringify(probe),
  );

  // App version through the health command (same source as the UI shows).
  const sysHealth = await invoke("system_health");
  check("system_health app_version matches package.json", sysHealth.ok === true && sysHealth.result?.app_version === PKG.version, JSON.stringify(sysHealth));

  // A real disk-backed call against the empty temp home: no threads yet.
  const threads = await invoke("chat_thread_list");
  check("chat_thread_list returns [] on a fresh home", threads.ok === true && Array.isArray(threads.result) && threads.result.length === 0, JSON.stringify(threads));

  // Unknown command: the Electron handler's NOT_IMPLEMENTED, same shape.
  const unknown = await invoke("definitely_not_a_command");
  check(
    "unknown command -> NOT_IMPLEMENTED error shape",
    unknown.ok === false && unknown.error?.code === "NOT_IMPLEMENTED" && typeof unknown.error?.message === "string",
    JSON.stringify(unknown),
  );

  // Invalid input is rejected before any desktop call happens.
  const badLink = await invoke("open_link", { url: "not a url" });
  check("open_link with a bad URL -> INVALID_INPUT", badLink.ok === false && badLink.error?.code === "INVALID_INPUT", JSON.stringify(badLink));

  // Desktop-only command: the Electron stub answers NOT_IMPLEMENTED honestly.
  const folder = await invoke("pick_folder");
  check("pick_folder -> NOT_IMPLEMENTED via the electron stub", folder.ok === false && folder.error?.code === "NOT_IMPLEMENTED", JSON.stringify(folder));

  // Slice 3 data-only commands: the Tauri shell owns the dialogs/OS calls,
  // the sidecar only computes the data. Export needs a saved thread first.
  const saved = await invoke("chat_thread_save", {
    threadId: "smoke-thread",
    title: "Smoke chat",
    messages: [{ role: "user", content: "hello" }],
  });
  check("chat_thread_save ok", saved.ok === true, JSON.stringify(saved));
  const exported = await invoke("chat_thread_export_data", { req: { thread_id: "smoke-thread", format: "md" } });
  check(
    "chat_thread_export_data returns filename + markdown",
    exported.ok === true && exported.result?.filename === "Smoke_chat.md" && exported.result?.content?.includes("# Smoke chat"),
    JSON.stringify(exported),
  );
  const exportedJson = await invoke("chat_thread_export_data", { req: { thread_id: "smoke-thread", format: "json" } });
  check(
    "chat_thread_export_data json format",
    exportedJson.ok === true && exportedJson.result?.filename === "Smoke_chat.json" && JSON.parse(exportedJson.result.content).title === "Smoke chat",
    JSON.stringify(exportedJson)?.slice(0, 200),
  );

  // files_resolve: the sidecar validates the chat file path for the shell.
  const libDir = path.join(home, "lib");
  await mkdir(libDir, { recursive: true });
  await writeFile(path.join(libDir, "note.md"), "# note\n");
  const resolved = await invoke("files_resolve", { folder: libDir, path: "note.md" });
  check(
    "files_resolve returns the real path",
    resolved.ok === true && resolved.result === path.join(libDir, "note.md"),
    JSON.stringify(resolved),
  );
  const escaped = await invoke("files_resolve", { folder: libDir, path: "../secret.md" });
  check("files_resolve refuses a path outside the folder", escaped.ok === false && escaped.error?.code === "INVALID_INPUT", JSON.stringify(escaped));
  const editor = await invoke("files_editor", { appId: "definitely-not-an-editor" });
  check("files_editor returns null for an unknown app", editor.ok === true && editor.result === null, JSON.stringify(editor));

  // Streaming end-to-end (sidecar side): a real streaming command's frames
  // arrive over /events with the channel id the invoke carried. The shell
  // forwards them as `localaide:frame` events and the frontend shim routes
  // them to the owning Channel (see tests/unit/tauri-channels.test.ts).
  const CH = 424242;
  const streamFrames = [];
  const streamRes = await fetch(`${base}/events`);
  const streamReader = streamRes.body.getReader();
  const streamDecoder = new TextDecoder();
  let streamBuf = "";
  let streamDone = false;
  const streamPump = (async () => {
    while (!streamDone) {
      const { done, value } = await streamReader.read();
      if (done) break;
      streamBuf += streamDecoder.decode(value, { stream: true });
      let idx;
      while ((idx = streamBuf.indexOf("\n\n")) >= 0) {
        const chunk = streamBuf.slice(0, idx);
        streamBuf = streamBuf.slice(idx + 2);
        for (const line of chunk.split("\n")) {
          if (line.startsWith("data:")) {
            try { streamFrames.push(JSON.parse(line.slice(5).trim())); } catch {}
          }
        }
      }
    }
  })();
  const selftest = await invoke("selftest_run", { channel: { __channelId: CH } });
  // The command resolves after its last frame; give the stream a beat to flush.
  await new Promise((r) => setTimeout(r, 500));
  streamDone = true;
  streamReader.cancel();
  await streamPump.catch(() => {});
  const mine = streamFrames.filter((f) => f.type === "frame" && f.channelId === CH);
  check(
    "selftest_run streams its 4 steps over /events with the channel id",
    selftest.ok === true && mine.length === 4 && mine.map((f) => f.message?.step).join(",") === "model,engine,load,reply",
    `result ok=${selftest.ok} frames=${JSON.stringify(mine.map((f) => f.message?.step))}`,
  );

  // Resilience: nothing that fails outside the guarded invoke path may take
  // the sidecar down (this is what the Tauri shell's health check relies on).
  const pidBefore = health.pid;
  const failing = await invoke("open_link", { url: "not a url" });
  check("a failing command leaves the sidecar answering /health", failing.ok === false && (await (await fetch(`${base}/health`)).json()).pid === pidBefore);
  for (const kind of ["throw", "reject", "spawn"]) {
    const injected = await fetch(`${base}/__fault?kind=${kind}`, { method: "POST" });
    check(`injected ${kind} fault is accepted`, injected.status === 200, `HTTP ${injected.status}`);
    await new Promise((r) => setTimeout(r, 300));
    const after = await (await fetch(`${base}/health`)).json().catch(() => null);
    check(`sidecar survives an uncaught ${kind} fault (same pid, still healthy)`, after?.ok === true && after.pid === pidBefore, JSON.stringify(after));
    const still = await invoke("config_load");
    check(`invoke still works after the ${kind} fault`, still.ok === true, JSON.stringify(still).slice(0, 200));
  }
  check("the faults were logged with a stack, not swallowed silently", /uncaughtException/.test(stderr) && /unhandledRejection/.test(stderr), stderr.slice(-400));

  // Malformed body: HTTP 400 with the same error envelope.
  const badBody = await fetch(`${base}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" });
  const badBodyJson = await badBody.json();
  check("malformed JSON body -> 400 INVALID_INPUT", badBody.status === 400 && badBodyJson.error?.code === "INVALID_INPUT", `HTTP ${badBody.status} ${JSON.stringify(badBodyJson)}`);

  // The streaming endpoint opens and speaks SSE.
  const eventsRes = await fetch(`${base}/events`);
  check("GET /events opens as an SSE stream", eventsRes.status === 200 && (eventsRes.headers.get("content-type") ?? "").includes("text/event-stream"), `HTTP ${eventsRes.status}`);
  const reader = eventsRes.body.getReader();
  const first = await Promise.race([
    reader.read(),
    new Promise((_, reject) => setTimeout(() => reject(new Error("no SSE bytes in 5s")), 5000)),
  ]);
  check("SSE first frame is the : connected comment", new TextDecoder().decode(first.value ?? new Uint8Array()).includes(": connected"), JSON.stringify(first.value));
  reader.cancel();
} finally {
  // Clean shutdown: SIGTERM must exit the process with code 0.
  child.kill("SIGTERM");
  const { code, signal } = await Promise.race([
    exitPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("sidecar did not exit within 10s of SIGTERM")), 10_000)),
  ]);
  check("SIGTERM shuts the sidecar down with exit code 0", code === 0 && signal === null, `code ${code}, signal ${signal}`);
}

// ---- Health check and restart path ----------------------------------------
// The Rust shell (src-tauri/src/lib.rs, spawn_supervisor) polls GET /health,
// treats a dead process or failed probes as "backend down", and respawns the
// sidecar, reading the new port from the ready line. Rust is not runnable in
// this smoke, so this models the shell's contract against the real sidecar:
// kill it hard, see /health fail, start a new one on a new port, and see the
// same data directory answer again.
async function startSidecar() {
  const c = spawn(process.execPath, [SIDECAR], {
    env: { ...process.env, LOCALAIDE_HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
  });
  c.stderr.resume();
  const exited = new Promise((resolve) => c.on("exit", (code, signal) => resolve({ code, signal })));
  const p = await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error("restarted sidecar not ready in 60s")), 60_000);
    c.stdout.on("data", (d) => {
      out += d.toString();
      const line = out.split("\n").find((l) => l.startsWith("LOCALAIDE_SIDECAR_READY "));
      if (line) {
        clearTimeout(timer);
        resolve(JSON.parse(line.slice("LOCALAIDE_SIDECAR_READY ".length)).port);
      }
    });
    exited.then(() => reject(new Error("restarted sidecar exited early")));
  });
  return { c, port: p, exited };
}
const probe = async (p) => {
  try {
    const r = await fetch(`http://127.0.0.1:${p}/health`, { signal: AbortSignal.timeout(3000) });
    return r.ok;
  } catch {
    return false;
  }
};
try {
  const first = await startSidecar();
  check("shell contract: a started sidecar passes the health probe", await probe(first.port));
  first.c.kill("SIGKILL");
  await first.exited;
  check("shell contract: a killed sidecar fails the health probe", !(await probe(first.port)));
  const second = await startSidecar();
  check("shell contract: the respawned sidecar reports a port and passes the probe", (await probe(second.port)) === true, `port ${second.port}`);
  const cfg2 = await (await fetch(`http://127.0.0.1:${second.port}/invoke`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cmd: "config_load", args: {} }),
  })).json();
  check("shell contract: invokes work again on the new port", cfg2.ok === true);
  second.c.kill("SIGTERM");
  await second.exited;
} catch (e) {
  check("health check / restart path", false, String(e?.message ?? e));
}

await rm(home, { recursive: true, force: true });

if (failures.length) {
  console.error(`\n${failures.length} sidecar smoke check(s) failed: ${failures.join(", ")}`);
  process.exit(1);
}
console.log("\nSidecar smoke test: all checks passed.");
