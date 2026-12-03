// Share my assistant: a local web server behind a Cloudflare quick tunnel.
// The page lets a phone read conversations (Viewer) or also chat, answer
// approvals for its own requests and run the self-test (Remote). Tokens are
// made once, shown once, and kept only as SHA-256 hashes. Ported from
// services/share/{mod,auth,pairing,server,tunnel,qr}.rs.

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AppError } from "../core/errors.mjs";
import { loadConfig } from "../core/config.mjs";
import { log } from "../core/log.mjs";
import { cloudflaredBinary, ensureCloudflared, cloudflaredStatus } from "./download.mjs";
import { listThreads, loadThread, saveThread, readThread, appendMessage } from "./threads.mjs";
import { startChat, cancelJob, decideTool } from "./chat.mjs";
import { engineStatus } from "./engine.mjs";
import { appVersion } from "./updates.mjs";
import { runSelfTest } from "./selftest.mjs";
import { mcpHandleRpc, webhookReceive, applySyncNotes, syncNotesForPush } from "./slice6.mjs";
import {
  GUEST_LINK_MAX_ACTIVE,
  GUEST_LINK_MAX_REPLIES,
  cleanGuestReply,
  findGuestLink,
  guestLinkCanReply,
  guestLinkLive,
  guestLinkPublic,
  guestLinkUrl,
  newGuestLink,
} from "./slice7.mjs";
import { updateConfig } from "../core/config.mjs";
import {
  cleanScopes,
  clientScopesForRole,
  normalizeShareClient,
  scopeAllows,
  shareClientPublic,
} from "./slice5.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PAGE = fs.readFileSync(path.join(here, "..", "share", "page.html"), "utf8");
const SCRIPT = fs.readFileSync(path.join(here, "..", "share", "app.js"), "utf8");
const GUEST_PAGE = fs.readFileSync(path.join(here, "..", "share", "guest.html"), "utf8");
const GUEST_SCRIPT = fs.readFileSync(path.join(here, "..", "share", "guest.js"), "utf8");
const MAX_BODY = 2 * 1024 * 1024;
const MAX_FAILURES_PER_MINUTE = 30;

// ---- Tokens (auth.rs) ----------------------------------------------------

const sha256 = (text) => crypto.createHash("sha256").update(text).digest();
const constantTimeEq = (a, b) =>
  a.length === b.length && crypto.timingSafeEqual(a, b);

const randomToken = () => crypto.randomBytes(24).toString("hex");

function makeTokens() {
  const viewerPlain = randomToken();
  const remotePlain = randomToken();
  return {
    viewerHash: sha256(viewerPlain),
    remoteHash: sha256(remotePlain),
    viewerPlain,
    remotePlain,
    /** The role a presented token grants, if any. */
    check(presented) {
      const t = String(presented ?? "").trim();
      if (t.length !== 48 || !/^[0-9a-fA-F]+$/.test(t)) return null;
      const h = sha256(t);
      // Check both, so the time taken does not say which one matched.
      const isRemote = constantTimeEq(h, this.remoteHash);
      const isViewer = constantTimeEq(h, this.viewerHash);
      return isRemote ? "remote" : isViewer ? "viewer" : null;
    },
  };
}

/** The token from an `Authorization: Bearer …` header. */
const bearer = (header) => {
  const h = header?.trim();
  if (!h) return null;
  const match = /^bearer\s+(.+)$/i.exec(h);
  return match ? match[1].trim() : null;
};

// ---- Share clients: the `share_clients` store (slice 5) ---------------------
// Registered clients with per-client scopes. A client token passes the gate
// on its own (query, X-LocalAide-Token, or Bearer) and carries its scopes;
// only its SHA-256 is stored, the plain token is shown once at issue time.
// `kind: "headless"` tokens are the headless auth control plane; `pairing`
// clients are issued from Settings → Share. Session pairing tokens keep
// working exactly as before: viewer reads, remote reads + chats + writes.

const clients = () => loadConfig().share_clients ?? [];
const saveClients = (list) => updateConfig((c) => { c.share_clients = list; });

const tokenHashHex = (token) => sha256(String(token ?? "")).toString("hex");

/** The registered client a token belongs to (live, unrevoked, unexpired), or null. */
export function findShareClient(token) {
  const t = String(token ?? "").trim();
  if (t.length !== 48 || !/^[0-9a-fA-F]+$/.test(t)) return null;
  const hash = tokenHashHex(t);
  const found = clients().find((c) => c.token_hash === hash && !c.revoked);
  if (!found) return null;
  if (found.expires_at && found.expires_at <= nowSecs()) return null;
  return found;
}

export function listShareClients() {
  return clients().map(shareClientPublic);
}

/** Issue a client token. Returns the public record plus the plain token, shown once. */
export function issueShareClient(input) {
  const plain = randomToken();
  const clean = normalizeShareClient(isObj(input) ? input : {});
  // The hash always comes from the fresh token above — a caller must never
  // supply one.
  clean.token_hash = tokenHashHex(plain);
  saveClients([...clients(), clean]);
  return { ...shareClientPublic(clean), token: plain };
}

export function revokeShareClient(id) {
  const list = clients().map((c) => (c.id === id ? { ...c, revoked: true } : c));
  saveClients(list);
  return list.map(shareClientPublic);
}

export function setShareClientScopes(id, scopes) {
  const clean = cleanScopes(scopes, ["read"]);
  const list = clients().map((c) => (c.id === id ? { ...c, scopes: clean } : c));
  saveClients(list);
  return list.map(shareClientPublic);
}

/** Refresh last_seen, at most once an hour, so reads do not rewrite config. */
function touchClientSeen(client) {
  if (client.last_seen_at && nowSecs() - client.last_seen_at < 3600) return;
  const stamp = nowSecs();
  saveClients(clients().map((c) => (c.id === client.id ? { ...c, last_seen_at: stamp } : c)));
}

const isObj = (value) => !!value && typeof value === "object" && !Array.isArray(value);

// ---- Guest share links: one thread, one signed token (slice 7) ------------------
// GOAT's GuestShareService shape: signed token, 24h TTL, quotas, guest
// read/reply view. Only the SHA-256 of a token is stored; the plain token
// is shown once at creation, inside the link. The guest page is served by
// this server, so a link only works while sharing is on — and only while
// `beta.guest_links_enabled` is on; flipping the switch off refuses every
// guest link at once, including existing ones.

const guestLinks = () => loadConfig().guest_links ?? [];
const saveGuestLinks = (list) => updateConfig((c) => { c.guest_links = list; });

export function listGuestLinks() {
  return guestLinks().map(guestLinkPublic);
}

/** Create a guest link for one thread. Returns the public record, the token (once), and the URL (null until sharing starts). */
export function createGuestLink(threadId, label) {
  if (loadConfig().beta?.guest_links_enabled !== true) {
    throw AppError.invalidInput("Guest links are off in Beta. Turn them on in Settings → Beta first.");
  }
  const list = guestLinks();
  if (list.filter((l) => guestLinkLive(l)).length >= GUEST_LINK_MAX_ACTIVE) {
    throw AppError.invalidInput(`There are already ${GUEST_LINK_MAX_ACTIVE} active guest links. Revoke one first.`);
  }
  const { link, token } = newGuestLink({ thread_id: threadId, label });
  saveGuestLinks([...list, link]);
  const status = shareStatus();
  return { link: guestLinkPublic(link), token, url: status.url ? guestLinkUrl(status.url, token) : null };
}

export function revokeGuestLink(id) {
  const list = guestLinks().map((l) => (l.id === id ? { ...l, revoked: true } : l));
  saveGuestLinks(list);
  return list.map(guestLinkPublic);
}

/** The live link a guest token belongs to, or null. */
export function findGuestLinkByToken(token) {
  return findGuestLink(guestLinks(), token);
}

function bumpGuestLink(id, patch) {
  saveGuestLinks(guestLinks().map((l) => (l.id === id ? { ...l, ...patch } : l)));
}

// ---- Pairing (pairing.rs) -------------------------------------------------

const PAIRING_QUERY = "token";
const pairingHash = (token) => sha256(token);
const pairingMatches = (stored, presented) => {
  const t = String(presented ?? "").trim();
  if (t.length !== 48 || !/^[0-9a-fA-F]+$/.test(t)) return false;
  return constantTimeEq(stored, sha256(t));
};
const tokenFromQuery = (url) => {
  const query = url.split("?")[1]?.split("#")[0];
  if (!query) return null;
  for (const pair of query.split("&")) {
    const [key, value] = pair.split("=");
    if (key === PAIRING_QUERY) return value;
  }
  return null;
};
const pairingUrl = (base, token) => `${base.replace(/\/+$/, "")}/?${PAIRING_QUERY}=${token}`;

/**
 * The confirmation code for a link token: the first five bytes of its
 * SHA-256, Crockford-base32'd (no 0/O/1/I/L/U, so reading it aloud is
 * unambiguous). The phone derives the same code from the token it holds.
 */
export function pairCodeFrom(token) {
  const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  const digest = sha256(String(token ?? ""));
  let code = "";
  let acc = 0n;
  let bits = 0;
  for (const byte of digest.subarray(0, 5)) {
    acc = (acc << 8n) | BigInt(byte);
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      const index = Number((acc >> BigInt(bits)) & 0x1fn);
      code += ALPHABET[index];
    }
  }
  return `${code.slice(0, 4)}-${code.slice(4, 8)}`;
}

/** The QR for text, as a compact SVG with quiet zones. */
export async function qrSvg(text) {
  // `qrcode` is CommonJS: its API is the module namespace itself, there is
  // no `QRCode` named export — destructuring it made every share start
  // throw here. (Second half of the slice-5 share-start fix.)
  const qrcode = await import("qrcode");
  return qrcode.toString(text, {
    type: "svg",
    errorCorrectionLevel: "M",
    margin: 2,
    color: { dark: "#14100c", light: "#ffffff" },
  });
}

// ---- The tunnel (tunnel.rs) ----------------------------------------------

/** The first trycloudflare.com link in a log line. */
export function findTunnelUrl(line) {
  const start = line.indexOf("https://");
  if (start < 0) return null;
  const rest = line.slice(start);
  const end = rest.search(/[\s|""]/) === -1 ? rest.length : rest.search(/[\s|""]/);
  const url = rest.slice(0, end);
  const host = url.replace(/^https:\/\//, "");
  const suffix = ".trycloudflare.com";
  return host.endsWith(suffix) &&
    host.length > suffix.length &&
    /^[a-zA-Z0-9.-]+$/.test(host)
    ? url
    : null;
}

/** A Cloudflare quick tunnel, which needs no account. */
function tunnelOpen(binary, port) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      binary,
      ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`],
      { stdio: ["ignore", "ignore", "pipe"], windowsHide: true },
    );
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill();
      reject(new AppError("TUNNEL_FAILED", "The Cloudflare tunnel did not open within 45 seconds. Check the internet connection."));
    }, 45_000);
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      if (settled) return;
      for (const line of stderr.split("\n")) {
        const url = findTunnelUrl(line);
        if (url) {
          settled = true;
          clearTimeout(timer);
          resolve({ child, url });
          return;
        }
      }
      // Keep only the tail for the error message.
      const lines = stderr.split("\n");
      if (lines.length > 30) stderr = lines.slice(-30).join("\n");
    });
    child.on("exit", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new AppError("TUNNEL_FAILED", "cloudflared stopped before the tunnel opened."));
    });
    child.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(AppError.internal(`cloudflared did not start: ${e}`));
    });
  });
}

// ---- The running share session -------------------------------------------

let running = null;

const nowSecs = () => Math.floor(Date.now() / 1000);

/** Live counters, so Settings → Share shows what the link did. */
const stats = { requests: 0, refused: 0, lastSeen: 0 };

const failureTimes = [];

const tooManyFailures = () => {
  const minuteAgo = Date.now() - 60_000;
  while (failureTimes.length && failureTimes[0] < minuteAgo) failureTimes.shift();
  return failureTimes.length >= MAX_FAILURES_PER_MINUTE;
};

const noteFailure = () => failureTimes.push(Date.now());

function secureHeaders(res, kind) {
  res.writeHead(200 === res.statusCode ? 200 : res.statusCode, {
    "Content-Type": kind,
    "Content-Security-Policy":
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
}

const jsonRes = (res, value, status = 200) => {
  res.statusCode = status;
  secureHeaders(res, "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
};

const errorRes = (res, status, message) => jsonRes(res, { error: message }, status);

/** The chat's current model, as /api/me reports it. */
function currentModel() {
  const cfg = loadConfig();
  const status = engineStatus();
  const id = (cfg.selected_models ?? [])[0] ?? null;
  return {
    name: id ?? status.model ?? null,
    online: cfg.cloud_llm_enabled === true,
    loaded: status.loaded,
  };
}

// Approvals started from a shared link: approval_id → job_id. Only those
// can be answered through /api/decide.
const shareApprovals = new Map();
const chatJobs = new Set();

// One guest reply at a time, server-wide: the share server forwards one
// channel's frames at a time, so a guest reply and a remote chat must
// never stream together, or each would steal the other's frames.
let guestReplyActive = false;

/** Reads the request body with the same 2 MB cap as the Rust server. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_BODY) {
      reject(new Error("The request is too large."));
      return;
    }
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY) {
        reject(new Error("The request is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text));
      } catch {
        reject(new Error("The request is not valid JSON."));
      }
    });
    req.on("error", () => reject(new Error("The request could not be read.")));
  });
}

/** Reads the raw request bytes (webhook HMAC is computed over these). */
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    if (declared > MAX_BODY) {
      reject(new Error("The request is too large."));
      return;
    }
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY) {
        reject(new Error("The request is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", () => reject(new Error("The request could not be read.")));
  });
}

/** One request to the share server. */
async function handle(req, res, shared, state) {
  const url = req.url ?? "/";
  const urlPath = url.split("?")[0] || "/";
  const method = (req.method ?? "GET").toUpperCase();

  // A small public health check: no token, no data, just "we are up".
  if (method === "GET" && urlPath === "/health") {
    jsonRes(res, { ok: true, service: "localaide-share" });
    return;
  }

  // Inbound webhooks are public and HMAC-signed (slice 6): the signature,
  // not a session token, authenticates them — so this route sits before
  // the token gate. Unknown trigger ids answer the same shape as a bad
  // signature, so probing cannot enumerate triggers.
  if (method === "POST" && urlPath.startsWith("/webhooks/")) {
    const triggerId = urlPath.slice("/webhooks/".length).split("/")[0];
    try {
      const raw = await readRawBody(req);
      const result = await webhookReceive(triggerId, raw, req.headers["x-localaide-signature"] ?? "");
      jsonRes(res, { status: result.status, detail: result.detail }, result.status === "delivered" ? 200 : 202);
    } catch (e) {
      errorRes(res, 400, String(e?.message ?? e));
    }
    return;
  }

  // Guest share links (slice 7): the guest page and its API sit before
  // the token gate, like webhooks — a guest token is the only auth they
  // need, and the pairing token must never be required for them. The beta
  // switch is read live on every request, so turning guest links off
  // refuses existing links at once.
  if (method === "GET" && urlPath === "/guest") {
    secureHeaders(res, "text/html; charset=utf-8");
    res.end(GUEST_PAGE);
    return;
  }
  if (method === "GET" && urlPath === "/guest.js") {
    secureHeaders(res, "text/javascript; charset=utf-8");
    res.end(GUEST_SCRIPT);
    return;
  }
  if (urlPath.startsWith("/api/guest/")) {
    const rest = urlPath.slice("/api/guest/".length).split("/");
    const guestToken = rest[0] ?? "";
    const guestAction = rest[1] ?? "";
    if (loadConfig().beta?.guest_links_enabled !== true) {
      stats.refused += 1;
      errorRes(res, 403, "Guest links are switched off on the owner's computer.");
      return;
    }
    const link = findGuestLinkByToken(guestToken);
    if (!link) {
      stats.refused += 1;
      noteFailure();
      errorRes(res, 401, "This guest link is not valid, or it expired. Ask the owner for a new one.");
      return;
    }
    if (method === "GET" && guestAction === "thread") {
      const thread = readThread(link.thread_id);
      if (!thread) {
        errorRes(res, 404, "That conversation is not here anymore.");
        return;
      }
      if (!link.last_seen_at || nowSecs() - link.last_seen_at >= 3600) {
        bumpGuestLink(link.id, { last_seen_at: nowSecs() });
      }
      jsonRes(res, {
        id: thread.id,
        title: thread.title ?? "Chat",
        messages: (thread.messages ?? []).filter((m) => m?.content),
        expires_at: link.expires_at,
        replies_used: link.replies_used ?? 0,
        replies_max: GUEST_LINK_MAX_REPLIES,
      });
      return;
    }
    if (method === "POST" && guestAction === "reply") {
      if (guestReplyActive || shared.onFrame) {
        errorRes(res, 409, "Another reply is running on this link — try again in a moment.");
        return;
      }
      if (!guestLinkCanReply(link)) {
        errorRes(res, 403, "This link has used all its replies.");
        return;
      }
      // Claimed before the body is read: two replies sent at once must not
      // both pass the check above and both use the quota.
      guestReplyActive = true;
      try {
        const body = await readBody(req);
        const text = cleanGuestReply(body);
        const thread = readThread(link.thread_id);
        if (!thread) {
          guestReplyActive = false;
          errorRes(res, 404, "That conversation is not here anymore.");
          return;
        }
        // History first: startChat adds the new message itself, so the
        // history must be everything before it, or the model sees it twice.
        const history = (thread.messages ?? [])
          .filter((m) => m?.content && !m.error)
          .map((m) => ({ role: m.role, content: m.content }));
        appendMessage(link.thread_id, { role: "user", content: text, guest: true, ts: Date.now() });
        bumpGuestLink(link.id, { replies_used: (link.replies_used ?? 0) + 1, last_seen_at: nowSecs() });
        // Read-only tools only (web search, read a page, recall off,
        // ask the user): files, skills, shell and subagents are off, so
        // no approval can ever fire from a guest turn, and the guest can
        // never change anything on the owner's computer.
        const jobId = startChat(
          {
            message: text,
            history,
            thread_id: link.thread_id,
            now: new Date().toString(),
            use_files: false,
            use_skills: false,
            use_shell: false,
            use_subagents: false,
            use_recall: false,
          },
          shared.channelId,
        );
        chatJobs.add(jobId);
        res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", ...secureFields() });
        res.write(`${JSON.stringify({ type: "job", payload: { job_id: jobId } })}\n`);
        shared.onFrame = (event) => {
          if (!state.stopping) res.write(`${JSON.stringify(event)}\n`);
        };
        shared.jobDone = () => {
          chatJobs.delete(jobId);
          guestReplyActive = false;
          res.end();
        };
      } catch (e) {
        guestReplyActive = false;
        if (!res.writableEnded) errorRes(res, 400, String(e?.message ?? e));
      }
      return;
    }
    errorRes(res, 404, "Not found.");
    return;
  }

  // Every other request needs a token: a registered client token (query,
  // X-LocalAide-Token, or Bearer) passes the gate on its own with its
  // scopes; otherwise the session's one-time pairing token passes, and the
  // Bearer viewer/remote token refines what it may do per endpoint.
  const presented = tokenFromQuery(url) ?? req.headers["x-localaide-token"] ?? "";
  const bearerToken = bearer(req.headers.authorization);
  const clientToken = presented && findShareClient(presented) ? presented : bearerToken;
  const client = clientToken ? findShareClient(clientToken) : null;
  if (client) {
    touchClientSeen(client);
  } else if (!pairingMatches(shared.pairingHash, presented)) {
    stats.refused += 1;
    // Guessing is slowed down; people with a valid link are never locked out.
    if (tooManyFailures()) {
      await new Promise((r) => setTimeout(r, 1000));
      errorRes(res, 429, "Too many refused requests. Try again in a minute.");
      return;
    }
    noteFailure();
    errorRes(res, 401, "This server needs its one-time pairing token. Open the pairing link shown on your computer.");
    return;
  }

  // The page holds no data. Its script gets the same token so the browser
  // can load it without knowing the password separately.
  if (method === "GET" && (urlPath === "/" || urlPath === "/index.html")) {
    const page = PAGE.replace("/app.js", `/app.js?${PAIRING_QUERY}=${presented}`);
    secureHeaders(res, "text/html; charset=utf-8");
    res.end(page);
    return;
  }
  if (method === "GET" && urlPath === "/app.js") {
    secureHeaders(res, "text/javascript; charset=utf-8");
    res.end(SCRIPT);
    return;
  }
  if (urlPath !== "/mcp" && !urlPath.startsWith("/api/")) {
    errorRes(res, 404, "Not found.");
    return;
  }

  // The confirmation code for the token in the request.
  if (method === "GET" && urlPath === "/api/pair-code") {
    if (client) {
      jsonRes(res, { code: pairCodeFrom(clientToken), role: "client", scopes: client.scopes });
    } else {
      const token = bearerToken;
      const role = token ? shared.tokens.check(token) : null;
      if (role) {
        jsonRes(res, { code: pairCodeFrom(token), role });
      } else {
        stats.refused += 1;
        errorRes(res, 401, "This link needs its token.");
      }
    }
    return;
  }

  // Without a client token, the Bearer token decides the role: remote links
  // read + chat + write, viewer links read. A pairing-only request reads.
  const bearerRole = bearerToken ? shared.tokens.check(bearerToken) : null;
  const scopes = client ? client.scopes : bearerRole ? clientScopesForRole(bearerRole) : ["read"];
  stats.requests += 1;
  stats.lastSeen = nowSecs();
  const needsScope = (endpoint) => {
    if (scopeAllows(scopes, endpoint)) return false;
    errorRes(res, 403, "This link does not have that permission. Ask the owner for a link with the right scope.");
    return true;
  };

  if (method === "GET" && urlPath === "/api/me") {
    if (needsScope("me")) return;
    jsonRes(res, { role: client ? "client" : (bearerRole ?? "viewer"), version: appVersion(), model: currentModel() });
    return;
  }
  if (method === "GET" && urlPath === "/api/threads") {
    if (needsScope("threads_read")) return;
    jsonRes(res, listThreads());
    return;
  }
  if (method === "GET" && urlPath.startsWith("/api/threads/")) {
    if (needsScope("threads_read")) return;
    const id = urlPath.slice("/api/threads/".length);
    try {
      jsonRes(res, loadThread(id));
    } catch {
      errorRes(res, 404, "That conversation is not here.");
    }
    return;
  }
  if (method === "POST" && urlPath.startsWith("/api/threads/")) {
    if (needsScope("threads_write")) return;
    try {
      const body = await readBody(req);
      saveThread({
        threadId: urlPath.slice("/api/threads/".length),
        title: String(body.title ?? "Chat"),
        systemPrompt: null,
        messages: Array.isArray(body.messages) ? body.messages : [],
        folder: null,
      });
      jsonRes(res, { ok: true });
    } catch (e) {
      errorRes(res, 400, String(e?.message ?? e));
    }
    return;
  }
  if (method === "POST" && urlPath === "/api/chat") {
    if (needsScope("chat")) return;
    if (guestReplyActive) {
      errorRes(res, 409, "A guest reply is running — try again in a moment.");
      return;
    }
    // One answer streams through the link at a time; a second would take
    // over the first one's stream and leave it open forever.
    if (shared.onFrame) {
      errorRes(res, 409, "An answer is already running through this link. Wait for it, or stop it first.");
      return;
    }
    try {
      const body = await readBody(req);
      // The link chats with the app's current model; it cannot pick another.
      delete body.target;
      const jobId = startChat(body, shared.channelId);
      chatJobs.add(jobId);
      // NDJSON: the job id first, then the events as they arrive.
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", ...secureFields() });
      res.write(`${JSON.stringify({ type: "job", payload: { job_id: jobId } })}\n`);
      shared.onFrame = (event) => {
        if (!state.stopping) res.write(`${JSON.stringify(event)}\n`);
      };
      shared.jobDone = () => {
        chatJobs.delete(jobId);
        res.end();
      };
    } catch (e) {
      errorRes(res, 400, String(e?.message ?? e));
    }
    return;
  }
  if (method === "POST" && urlPath === "/api/decide") {
    if (needsScope("chat")) return;
    try {
      const body = await readBody(req);
      const approvalId = String(body.approval_id ?? "");
      const jobId = approvalId.split(":")[0];
      if (!chatJobs.has(jobId)) {
        errorRes(res, 403, "Only questions from this link can be answered here.");
        return;
      }
      const decision = String(body.decision ?? "");
      if (!["allow", "allow_chat", "deny"].includes(decision)) {
        errorRes(res, 400, "Answer allow, allow_chat or deny.");
        return;
      }
      jsonRes(res, { delivered: decideTool(approvalId, decision) });
    } catch (e) {
      errorRes(res, 400, String(e?.message ?? e));
    }
    return;
  }
  if (method === "POST" && urlPath === "/api/cancel") {
    if (needsScope("chat")) return;
    try {
      const body = await readBody(req);
      const job = String(body.job_id ?? "");
      if (chatJobs.has(job)) {
        cancelJob(job);
        jsonRes(res, { ok: true });
      } else {
        errorRes(res, 403, "That answer was not started from this link.");
      }
    } catch (e) {
      errorRes(res, 400, String(e?.message ?? e));
    }
    return;
  }
  if (method === "POST" && urlPath === "/api/selftest") {
    if (needsScope("chat")) return;
    res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", ...secureFields() });
    const report = await runSelfTest((step) => {
      if (!state.stopping) res.write(`${JSON.stringify({ type: "step", payload: step })}\n`);
    });
    if (!state.stopping) res.write(`${JSON.stringify({ type: "report", payload: report })}\n`);
    res.end();
    return;
  }
  // LocalAide as an MCP server (slice 6, row 15): one JSON-RPC 2.0 server
  // at /mcp. Any authenticated token may call the read-only tools; the
  // write tools (create note, ask) need a client token with the mcp scope.
  if (urlPath === "/mcp") {
    if (method === "GET") {
      jsonRes(res, { service: "localaide-mcp", protocol: "2024-11-05", tools: ["localaide_describe", "localaide_list_threads", "localaide_search_memory", "localaide_create_note", "localaide_ask"] });
      return;
    }
    if (method !== "POST") {
      errorRes(res, 405, "POST a JSON-RPC 2.0 request to /mcp.");
      return;
    }
    const canWrite = client ? (client.scopes ?? []).includes("mcp") : false;
    try {
      const body = await readBody(req);
      const result = await mcpHandleRpc(body, canWrite);
      if (result === null) {
        res.statusCode = 202;
        secureHeaders(res, "application/json; charset=utf-8");
        res.end("");
        return;
      }
      jsonRes(res, result);
    } catch (e) {
      errorRes(res, 400, String(e?.message ?? e));
    }
    return;
  }
  // Memory sync with the hub (slice 6, row 3): GET returns this machine's
  // notes, POST merges the caller's notes (newer wins, losers kept 30
  // days for revert). Any authenticated token may sync — the node's
  // pairing link is the trust the hub enrolled with; a client token with
  // the memory_sync scope is the tighter alternative.
  if (urlPath === "/api/memory-sync") {
    // A viewer link only reads chats: it may not read or overwrite notes.
    const syncAllowed = client ? scopeAllows(scopes, "memory_sync") : bearerRole !== "viewer";
    if (!syncAllowed) {
      errorRes(res, 403, "This link does not have that permission. Ask the owner for a link with the right scope.");
      return;
    }
    if (method === "GET") {
      jsonRes(res, { notes: syncNotesForPush() });
      return;
    }
    if (method === "POST") {
      try {
        const body = await readBody(req);
        jsonRes(res, applySyncNotes(body.notes ?? []));
      } catch (e) {
        errorRes(res, 400, String(e?.message ?? e));
      }
      return;
    }
    errorRes(res, 405, "GET or POST /api/memory-sync.");
    return;
  }
  errorRes(res, 404, "Not found.");
}

const secureFields = () => ({
  "Referrer-Policy": "no-referrer",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
});


// ---- Start / stop / status -----------------------------------------------

/** Start sharing. tunnel=false serves on 127.0.0.1 only; lan binds 0.0.0.0. */
export async function startShare({ tunnel = true, lan = false } = {}) {
  if (running) {
    throw AppError.invalidInput("Sharing is already on. Stop it first to make new links.");
  }
  if (tunnel && !cloudflaredBinary()) {
    throw new AppError("CLOUDFLARED_MISSING", "cloudflared is not on this computer yet. Download it in Settings → Share.");
  }
  const tokens = makeTokens();
  const pairingToken = randomToken();
  // Not `pairingHash = pairingHash(...)`: the local would shadow the
  // module-level hash function and throw a TDZ ReferenceError, so sharing
  // could never start. (Found by slice 5's end-to-end share test.)
  const pairingTokenHash = pairingHash(pairingToken);
  const shared = {
    tokens,
    pairingHash: pairingTokenHash,
    channelId: Math.floor(Math.random() * 1e9),
    onFrame: null,
    jobDone: null,
  };
  const state = { stopping: false, server: null, tunnelChild: null };

  // The bus frames carry {channelId, message}; the server forwards the
  // events of its own channel as NDJSON.
  const { bus } = await import("../core/channels.mjs");
  const onFrame = ({ channelId, message }) => {
    if (channelId === shared.channelId && shared.onFrame) {
      shared.onFrame(message);
      if (message?.type === "done" || message?.type === "error") {
        const done = shared.jobDone;
        shared.onFrame = null;
        shared.jobDone = null;
        done?.();
      }
    }
  };
  bus.on("frame", onFrame);

  const server = http.createServer((req, res) => {
    handle(req, res, shared, state).catch((e) => {
      try {
        errorRes(res, 500, String(e?.message ?? e));
      } catch {
        /* the socket may be gone */
      }
    });
  });
  const port = await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, lan ? "0.0.0.0" : "127.0.0.1", () => resolve(server.address().port));
  });
  state.server = server;

  let url = `http://127.0.0.1:${port}`;
  if (tunnel) {
    try {
      const opened = await tunnelOpen(cloudflaredBinary(), port);
      state.tunnelChild = opened.child;
      url = opened.url;
    } catch (e) {
      bus.off("frame", onFrame);
      server.close();
      throw e;
    }
  }
  log("info", "sharing started", url);

  const remoteLink = `${url}/#k=${tokens.remotePlain}`;
  const pairCode = pairCodeFrom(tokens.remotePlain);
  const qr = await qrSvg(remoteLink);
  running = {
    stop: () => {
      state.stopping = true;
      guestReplyActive = false;
      bus.off("frame", onFrame);
      state.tunnelChild?.kill();
      server.close();
    },
    port,
    url,
    startedAt: nowSecs(),
    pairCode,
    qr,
  };
  return {
    status: shareStatus(),
    viewer_link: `${url}/#k=${tokens.viewerPlain}`,
    remote_link: remoteLink,
    pair_code: pairCode,
    qr_svg: qr,
    pairing_url: pairingUrl(url, pairingToken),
    pairing_token: pairingToken,
  };
}

/** Stop sharing: the tunnel closes, the server stops, the tokens are gone. */
export function stopShare() {
  if (running) {
    running.stop();
    log("info", "sharing stopped", `port ${running.port}`);
    running = null;
  }
  return shareStatus();
}

export function shareStatus() {
  const cloudflared = cloudflaredStatus();
  if (running) {
    return {
      on: true,
      url: running.url,
      started_at: running.startedAt,
      requests: stats.requests,
      refused: stats.refused,
      last_seen: stats.lastSeen > 0 ? stats.lastSeen : null,
      cloudflared,
    };
  }
  return {
    on: false,
    url: null,
    started_at: null,
    requests: stats.requests,
    refused: stats.refused,
    last_seen: stats.lastSeen > 0 ? stats.lastSeen : null,
    cloudflared,
  };
}

/** The pair info of the running session, QR included. */
export function pairInfo() {
  return {
    pair_code: running?.pairCode ?? "",
    qr_svg: running?.qr ?? "",
    on: Boolean(running),
  };
}

/** Fetch cloudflared now, with progress on the channel. */
export async function fetchCloudflared(onProgress) {
  await ensureCloudflared({ onProgress });
  return cloudflaredStatus();
}

/** Called on quit. */
export function shutdownShare() {
  stopShare();
}
