// Node sidecar server — Slice 1 of the Tauri migration.
//
// The 45 Node services in electron/services/ stay exactly as-is and run in
// this process. The server wraps the SAME command dispatch the Electron
// backend uses: it registers the `electron` stub loader (so ./ipc.mjs and
// the services load in plain Node), then captures the `localaide:invoke`
// handler by calling registerCommands with a fake `ipc` object. No
// copy-paste of the command table, no fork of the dispatch.
//
// Transport: localhost HTTP. Chosen over stdio JSON-lines because the Tauri
// shell can drive it with a plain HTTP client (reqwest), concurrent invokes
// just work, it is debuggable with curl, and it carries a /health endpoint
// for the shell's readiness probe. The server binds 127.0.0.1 only.
//
// Interface (for the Tauri shell, slice 2):
//   POST /invoke  { cmd, args } -> { ok: true, result } on success, or
//                  { ok: false, error: { code, message, detail, retryable } }
//                  on failure. `error` is the AppError shape the Electron
//                  handler throws (see electron/core/errors.mjs); unknown
//                  commands are NOT_IMPLEMENTED, bad input INVALID_INPUT.
//                  Handlers returning undefined arrive as `result: null`
//                  (JSON has no undefined). Always HTTP 200 for a dispatched
//                  command; 400 for an unparseable body, 404/405 otherwise.
//   GET  /health  { ok: true, version, pid, uptime_secs }
//   GET  /events  Server-sent events. Streaming channels (the Channel<T>
//                  frames the frontend subscribes to) and app events arrive
//                  here as JSON lines: `data: {"type":"frame","channelId":N,
//                  "message":...}` and `data: {"type":"event","name":...,
//                  "payload":...}`. Frames are broadcast to every client;
//                  the shell routes by channelId. A `: ping` heartbeat is
//                  sent every 25s.
//   stdout carries ONE machine-readable line on startup:
//                  LOCALAIDE_SIDECAR_READY {"port":N,"pid":N,"version":"x"}
//                  All other logging goes to stderr, so stdout stays clean
//                  for the parent to parse.
//   Port: LOCALAIDE_SIDECAR_PORT, or --port N, or 0 (OS-assigned).
//   Shutdown: SIGTERM / SIGINT close the server and exit 0.
//   Faults: uncaughtException / unhandledRejection are logged and survived.
//
// Run: `node electron/sidecar.mjs` (no build step, no dependencies beyond
// Node 24 built-ins). Data lives wherever LOCALAIDE_HOME points, same as
// the Electron backend (~/.aiassistant by default).

import { register } from "node:module";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

register(new URL("./electron-stub-loader.mjs", import.meta.url));

// Dynamic import: the stub loader must be registered first, and ./ipc.mjs
// (via assist/attach) imports "electron".
const { registerCommands } = await import("./ipc.mjs");
const { bus } = await import("./core/channels.mjs");
const { log: appLog } = await import("./core/log.mjs");
const { appVersion } = await import("./services/updates.mjs");

const VERSION = appVersion();
const STARTED_AT = Date.now();
const MAX_BODY_BYTES = 64 * 1024 * 1024;

const log = (...parts) => console.error("[sidecar]", ...parts);

// ---- Last-resort handlers --------------------------------------------------
// Anything thrown outside the guarded invoke path (a child process "error"
// event nobody listened for, a rejected promise nobody awaited, a timer
// callback) used to end the whole Node process silently, and the shell then
// failed every invoke forever. Log it with the stack and keep serving a
// one-off fault. Node warns that state may be inconsistent after an uncaught
// exception (the engine, embedding and rerank modules keep module-level
// process state), so a repeating fault is not "safe to keep alive": more than
// FAULT_LIMIT faults inside FAULT_WINDOW_MS exits non-zero and lets the shell
// respawn us clean.
const FAULT_LIMIT = 5;
const FAULT_WINDOW_MS = 60_000;
const faultTimes = [];
function noteFault(kind, error) {
  const detail = error?.stack || String(error);
  log(`${kind}:`, detail);
  try {
    appLog("error", `sidecar ${kind}`, detail.slice(0, 2000));
  } catch {
    /* logging must never throw from inside a fault handler */
  }
  const now = Date.now();
  faultTimes.push(now);
  while (faultTimes.length && now - faultTimes[0] > FAULT_WINDOW_MS) faultTimes.shift();
  if (faultTimes.length > FAULT_LIMIT) {
    log(`more than ${FAULT_LIMIT} faults in ${FAULT_WINDOW_MS / 1000}s, exiting so the shell can restart the backend.`);
    process.exit(1);
  }
}
process.on("uncaughtException", (e, origin) => noteFault(`uncaughtException (${origin})`, e));
process.on("unhandledRejection", (reason) => noteFault("unhandledRejection", reason));

// ---- Dispatch: reuse registerCommands verbatim ---------------------------
// registerCommands only uses `ipc.handle` to receive the handler, and only
// touches `event.sender` when an onChannel callback is given. We pass
// neither a real ipc nor onChannel: the handler is captured and invoked
// directly, and channel frames flow out over /events instead.
let invokeHandler = null;
registerCommands({
  handle: (_channel, fn) => {
    invokeHandler = fn;
  },
});

/** The AppError shape the frontend reads: code + message (+ detail). */
function errorShape(e) {
  if (e && typeof e === "object" && "code" in e && "message" in e) {
    return {
      code: String(e.code),
      message: String(e.message),
      detail: e.detail ?? null,
      retryable: e.retryable === true,
    };
  }
  return {
    code: "INTERNAL",
    message: "Something in LocalAide failed. Try again.",
    detail: String(e?.stack || e),
    retryable: false,
  };
}

async function dispatch(cmd, args) {
  try {
    const result = await invokeHandler(null, { cmd, args });
    return { ok: true, result: result ?? null };
  } catch (e) {
    return { ok: false, error: errorShape(e) };
  }
}

// ---- HTTP ----------------------------------------------------------------

function sendJson(res, status, payload) {
  let body;
  try {
    body = JSON.stringify(payload);
  } catch (e) {
    // A handler returned something JSON cannot carry (e.g. BigInt). The
    // Electron bridge would have structured-cloned it; over HTTP the honest
    // answer is an INTERNAL error, not a crashed connection.
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: errorShape(e) }));
    return;
  }
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("Request body too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/** SSE clients; every channel frame / app event is broadcast to all of them. */
const eventClients = new Set();
const broadcastEvent = (payload) => {
  const line = `data: ${JSON.stringify(payload)}\n\n`;
  for (const res of [...eventClients]) {
    if (!res.write(line)) {
      /* backpressure on a slow client: Node buffers; a dead socket is
         pruned on its close event, so no per-client queue is kept here. */
    }
  }
};
bus.on("frame", ({ channelId, message }) => broadcastEvent({ type: "frame", channelId, message }));
bus.on("app-event", ({ name, payload }) => broadcastEvent({ type: "event", name, payload }));

/**
 * Only the app's own shell may talk to the sidecar. The shell (and the
 * smoke tests) call 127.0.0.1:<port> directly and send no Origin. A web
 * page can reach a localhost port too: a cross-site POST always carries an
 * Origin header (browser CSRF), and a DNS-rebinding page arrives with its
 * own domain in Host. Both are refused before any command runs.
 */
function requestAllowed(headers, port) {
  const host = String(headers.host ?? "").toLowerCase();
  const okHost = host === `127.0.0.1:${port}` || host === `localhost:${port}` || host === `[::1]:${port}`;
  if (!okHost) return false;
  const origin = headers.origin;
  if (origin === undefined || origin === "") return true;
  // The Tauri webview's own origins, should the shell ever forward one.
  return /^(tauri:\/\/localhost|https?:\/\/tauri\.localhost)$/i.test(String(origin));
}

const server = http.createServer(async (req, res) => {
  try {
    if (!requestAllowed(req.headers, server.address()?.port)) {
      sendJson(res, 403, {
        ok: false,
        error: { code: "FORBIDDEN", message: "This backend only answers LocalAide itself.", detail: null, retryable: false },
      });
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        pid: process.pid,
        uptime_secs: Math.floor((Date.now() - STARTED_AT) / 1000),
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/events") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      eventClients.add(res);
      const heartbeat = setInterval(() => res.write(": ping\n\n"), 25_000);
      res.on("close", () => {
        clearInterval(heartbeat);
        eventClients.delete(res);
      });
      return;
    }
    // Test hook, off unless the smoke test sets LOCALAIDE_SIDECAR_FAULTS=1:
    // raises the faults the process-level handlers exist for.
    if (process.env.LOCALAIDE_SIDECAR_FAULTS === "1" && req.method === "POST" && url.pathname === "/__fault") {
      const kind = url.searchParams.get("kind");
      if (kind === "throw") setTimeout(() => { throw new Error("injected uncaught exception"); }, 0);
      else if (kind === "reject") Promise.reject(new Error("injected unhandled rejection"));
      else if (kind === "spawn") spawn(path.join(os.tmpdir(), "localaide-no-such-binary"), []); // emits an unhandled "error" event
      sendJson(res, 200, { ok: true, result: kind });
      return;
    }
    if (req.method === "POST" && url.pathname === "/invoke") {
      let raw;
      try {
        raw = await readBody(req);
      } catch (e) {
        sendJson(res, 400, { ok: false, error: errorShape(e) });
        return;
      }
      let body;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        sendJson(res, 400, {
          ok: false,
          error: { code: "INVALID_INPUT", message: "Request body is not valid JSON.", detail: null, retryable: false },
        });
        return;
      }
      if (!body || typeof body !== "object" || typeof body.cmd !== "string" || !body.cmd) {
        sendJson(res, 400, {
          ok: false,
          error: { code: "INVALID_INPUT", message: "Invoke needs { cmd, args }.", detail: null, retryable: false },
        });
        return;
      }
      sendJson(res, 200, await dispatch(body.cmd, body.args ?? {}));
      return;
    }
    sendJson(res, req.method === "GET" || req.method === "POST" ? 404 : 405, {
      ok: false,
      error: { code: "NOT_FOUND", message: `No such sidecar route: ${req.method} ${url.pathname}`, detail: null, retryable: false },
    });
  } catch (e) {
    log("request failed:", e?.stack || e);
    if (!res.headersSent) {
      sendJson(res, 500, { ok: false, error: errorShape(e) });
    } else {
      res.destroy();
    }
  }
});

// ---- Startup / shutdown ---------------------------------------------------

function requestedPort() {
  const arg = process.argv.find((a) => a.startsWith("--port="));
  if (arg) {
    const n = Number(arg.slice("--port=".length));
    if (Number.isInteger(n) && n >= 0 && n <= 65535) return n;
  }
  const env = Number(process.env.LOCALAIDE_SIDECAR_PORT);
  if (Number.isInteger(env) && env >= 0 && env <= 65535) return env;
  return 0;
}

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, shutting down.`);
  server.closeAllConnections?.();
  server.close(() => process.exit(0));
  // A stuck socket must not hold the process open: exit either way.
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

server.on("error", (e) => {
  if (server.listening) {
    // A server-level error after startup must not end the backend.
    noteFault("server error", e);
    return;
  }
  log("failed to start:", e?.stack || e);
  process.exit(1);
});
server.on("clientError", (_e, socket) => {
  if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  else socket.destroy();
});

server.listen(requestedPort(), "127.0.0.1", () => {
  const { port } = server.address();
  // The ONLY line on stdout: the parent (Tauri shell) parses it for the port.
  console.log(`LOCALAIDE_SIDECAR_READY ${JSON.stringify({ port, pid: process.pid, version: VERSION })}`);
  log(`listening on 127.0.0.1:${port} (pid ${process.pid}, version ${VERSION})`);
  // Scheduled automations run while the app is open (daily, hourly, every N minutes).
  import("./services/automations.mjs")
    .then((m) => m.startAutomationScheduler())
    .catch((e) => log("automation scheduler did not start:", e?.message ?? e));
});
