// Web search and page reading over public HTTP APIs. Every provider works
// without a key: DuckDuckGo, Wikipedia, the Jina Reader, Exa (through its
// public MCP endpoint) and Firecrawl. A key pasted into Settings raises the
// free limits. Ported from services/websearch/mod.rs.

import dns from "node:dns/promises";
import { AppError } from "../core/errors.mjs";
import { loadConfig, updateConfig } from "../core/config.mjs";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const USER_AGENT = "Mozilla/5.0 (compatible; LocalAide/0.3; +https://github.com/omarjson/LocalAide)";
/** The order "Automatic" tries providers in. Each is keyless. */
const AUTO_SEARCH_ORDER = ["duckduckgo", "exa", "wikipedia"];

const BASES = {
  // The lite endpoint serves a small regular table of results and is far
  // cheaper to parse than the full HTML page.
  ddg: "https://lite.duckduckgo.com",
  wikipedia: "https://en.wikipedia.org",
  jina: "https://r.jina.ai",
  exa: "https://api.exa.ai",
  exaMcp: "https://mcp.exa.ai",
  firecrawl: "https://api.firecrawl.dev",
};

/** One selectable provider, as the Settings screen renders it. */
export const PROVIDER_TABLE = [
  { id: "auto", label: "Automatic", needs_key: false, takes_key: false, supports: "search", note: "Tries any provider you added a key for, then DuckDuckGo, Exa and Wikipedia, and uses the first that answers." },
  { id: "duckduckgo", label: "DuckDuckGo", needs_key: false, takes_key: false, supports: "search", note: "Private web search. No key." },
  { id: "exa", label: "Exa", needs_key: false, takes_key: true, supports: "search+crawl", note: "Search built for AI. Works without a key at a free rate limit; a key raises it." },
  { id: "firecrawl", label: "Firecrawl", needs_key: false, takes_key: true, supports: "search+crawl", note: "Search and clean page text. Works without a key (a small free allowance per computer), with a key, or on your own computer." },
  { id: "wikipedia", label: "Wikipedia", needs_key: false, takes_key: false, supports: "search", note: "Encyclopedia articles only. No key." },
  { id: "jina", label: "Jina Reader", needs_key: false, takes_key: false, supports: "crawl", note: "Reads a page as text. No key." },
  { id: "direct", label: "Direct", needs_key: false, takes_key: false, supports: "crawl", note: "Reads the page straight from this computer, with no reader service in between. The site sees your address." },
];

const knownProvider = (id) => PROVIDER_TABLE.some((p) => p.id === id);

/** The user's web settings, read from the config on every request. */
function webKeys() {
  const ws = loadConfig().web_search ?? {};
  return {
    exa_api_key: ws.exa_api_key ?? null,
    firecrawl_api_key: ws.firecrawl_api_key ?? null,
    firecrawl_base_url: ws.firecrawl_base_url ?? null,
  };
}

const keyFor = (keys, id) => {
  const key = id === "exa" ? keys.exa_api_key : id === "firecrawl" ? keys.firecrawl_api_key : null;
  const trimmed = key?.trim();
  return trimmed ? trimmed : null;
};

const firecrawlBase = (keys, fallback) => {
  const base = keys.firecrawl_base_url?.trim().replace(/\/+$/, "");
  return base || fallback;
};

/** True when page reading should go to Firecrawl by default. */
const prefersFirecrawl = (keys) =>
  keyFor(keys, "firecrawl") !== null ||
  (keys.firecrawl_base_url ?? "").trim() !== "";

const defaultProvider = (cfg) => {
  const wanted = cfg.web_search?.provider;
  return knownProvider(wanted) ? wanted : "auto";
};

// ---- HTTP helpers ----------------------------------------------------

/** How long one web request may take before it is given up. */
const REQUEST_TIMEOUT_MS = 20_000;

/** A web failure the model and the user can read (never the generic "Something failed"). */
const webError = (message, detail = null) => new AppError("WEB_FAILED", message, { detail, retryable: true });

function checkStatus(status, who = "The web provider") {
  if (status === 429) {
    throw new AppError("WEB_RATE_LIMITED", `${who} is rate-limiting this computer. Wait a moment, or pick another provider in Settings → Web search.`, { retryable: true });
  }
  if (status === 401 || status === 403) {
    throw new AppError("WEB_AUTH_FAILED", `${who} refused the request (HTTP ${status}). If you added a key, check it in Settings → Web search.`);
  }
  if (status < 200 || status >= 300) {
    throw webError(`${who} answered with HTTP ${status}.`);
  }
}

/** The charset a response declares, for decoding; UTF-8 when unknown. */
function charsetOf(response) {
  const type = response.headers?.get?.("content-type") ?? "";
  const match = /charset=["']?([\w-]+)/i.exec(type);
  if (!match) return "utf-8";
  try {
    new TextDecoder(match[1]);
    return match[1];
  } catch {
    return "utf-8";
  }
}

/**
 * Reads a body with a size cap, so a hostile endpoint cannot fill memory.
 * The read stops at the cap; `truncate` keeps what arrived instead of
 * failing (a long page is still worth reading in part).
 */
async function readCapped(response, { truncate = false, cap = MAX_RESPONSE_BYTES } = {}) {
  const declared = Number(response.headers?.get?.("content-length") ?? NaN);
  if (!truncate && Number.isFinite(declared) && declared > cap) {
    throw webError("The web answer was larger than LocalAide reads at once.");
  }
  const decoder = new TextDecoder(charsetOf(response), { fatal: false });
  if (!response.body?.getReader) {
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength > cap && !truncate) throw webError("The web answer was larger than LocalAide reads at once.");
    return decoder.decode(buffer.slice(0, cap));
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (size + value.byteLength > cap) {
        if (!truncate) throw webError("The web answer was larger than LocalAide reads at once.");
        chunks.push(value.subarray(0, cap - size));
        size = cap;
        break;
      }
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.byteLength;
  }
  return decoder.decode(all);
}

/** One request with a timeout, joined to the caller's Stop signal. */
async function fetchUrl(url, options = {}) {
  const { signal, timeoutMs = REQUEST_TIMEOUT_MS, ...rest } = options;
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    return await fetch(url, {
      ...rest,
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { "User-Agent": USER_AGENT, ...(rest.headers ?? {}) },
    });
  } catch (e) {
    if (e instanceof AppError) throw e;
    if (signal?.aborted) {
      const stopped = new AppError("CANCELLED", "Stopped.");
      stopped.name = "AbortError";
      throw stopped;
    }
    if (timeout.aborted || e?.name === "TimeoutError") {
      throw webError(`${hostOf(url)} took longer than ${Math.round(timeoutMs / 1000)} s to answer.`);
    }
    throw webError(`Could not reach ${hostOf(url)}. Check the internet connection.`, String(e?.cause ?? e));
  }
}

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return "the web";
  }
};

async function getJson(url, accept = "*/*", signal) {
  const response = await fetchUrl(url, { headers: { Accept: accept }, signal });
  const title = response.headers.get("x-title");
  checkStatus(response.status, hostOf(url));
  return { body: await readCapped(response), title };
}

async function postJson(url, headers, body, signal) {
  const response = await fetchUrl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
    signal,
  });
  checkStatus(response.status, hostOf(url));
  return readCapped(response);
}

// ---- URL validation ---------------------------------------------------

export function isPrivateV4(ip) {
  const [a, b, c] = ip.split(".").map(Number);
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 100 && (b & 0xc0) === 64) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** True for IPv6 addresses (without brackets) that are not public. */
export function isPrivateV6(raw) {
  const v6 = String(raw).toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (v6 === "::1" || v6 === "::") return true;
  if (/^fe[89ab]/.test(v6)) return true; // link-local
  if (/^f[cd]/.test(v6)) return true; // unique local
  if (/^ff/.test(v6)) return true; // multicast
  if (v6.startsWith("2001:db8:") || v6.startsWith("2001:0db8:")) return true; // documentation
  // IPv4-mapped / translated, dotted (::ffff:1.2.3.4) or hex (::ffff:7f00:1).
  const dotted = /^(?:::ffff:|64:ff9b::)(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(v6);
  if (dotted) return isPrivateV4(dotted[1]);
  const hex = /^(?:::ffff:|64:ff9b::)([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
  if (hex) {
    const hi = parseInt(hex[1], 16);
    const lo = parseInt(hex[2], 16);
    return isPrivateV4(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
  }
  return false;
}

/** Hosts that only make sense inside the user's own computer or network. */
function isPrivateHost(parsed) {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return true;
  const name = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  // Bracketed IPv6 arrives as [::1]; check it before the dotted-name rules.
  if (name.startsWith("[") && name.endsWith("]")) return isPrivateV6(name);
  if (name === "localhost" || !name.includes(".")) return true;
  if (/\.(localhost|local|internal|lan|home\.arpa|intranet)$/.test(name)) return true;
  // IPv4 (the parsed hostname is already normalized for IPv4)
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(name)) return isPrivateV4(name);
  return false;
}

/** Resolves a host and refuses it when any address is private (direct reads). */
async function assertPublicAddress(hostname) {
  const name = hostname.replace(/^\[|\]$/g, "");
  let addresses;
  try {
    addresses = await dns.lookup(name, { all: true, verbatim: true });
  } catch {
    throw webError(`Could not find ${hostname}. Check the address.`);
  }
  for (const { address, family } of addresses) {
    if (family === 4 ? isPrivateV4(address) : isPrivateV6(address)) {
      throw AppError.invalidInput("That address points inside this computer or your local network, so LocalAide will not read it.");
    }
  }
}

/**
 * Crawl targets must be plain http(s) URLs on a public host, without
 * embedded credentials: the address goes to an online reader, so addresses
 * inside the user's own computer or network never leave it.
 */
export function validateCrawlUrl(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw AppError.invalidInput("That is not a valid URL to read.");
  }
  if (parsed.username || parsed.password) {
    throw AppError.invalidInput("Do not put a username or password in the URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw AppError.invalidInput("Only http and https pages can be read.");
  }
  if (isPrivateHost(parsed)) {
    throw AppError.invalidInput(
      "Pages on this computer or your local network cannot be read here, because the address would be sent to an online reader.",
    );
  }
  return parsed;
}

// ---- Small HTML/JSON parsers -----------------------------------------

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—",
  hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", copy: "©", reg: "®", trade: "™",
  middot: "·", bull: "•", laquo: "«", raquo: "»", deg: "°", euro: "€", pound: "£", yen: "¥",
};

/** Decodes HTML entities in one pass, so `&amp;lt;` stays `&lt;`. */
export const decodeEntities = (s) =>
  String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });

/** Drop `<...>` spans from a DDG snippet fragment. */
function stripTags(s) {
  let out = "";
  let depth = 0;
  for (const c of s) {
    if (c === "<") depth += 1;
    else if (c === ">") depth = Math.max(0, depth - 1);
    else if (depth === 0) out += c;
  }
  return out;
}

const collapseSpace = (s) => s.split(/\s+/).filter(Boolean).join(" ");

/** The value of one attribute in an HTML open tag, either quote style. */
function tagAttr(tag, name) {
  let search = 0;
  while (true) {
    const found = tag.indexOf(name, search);
    if (found < 0) return null;
    search = found + name.length;
    const beforeOk = found > 0 && /\s/.test(tag[found - 1]);
    const rest = tag.slice(search).trimStart();
    if (!beforeOk || !rest.startsWith("=")) continue;
    const value = rest.slice(1).trimStart();
    const q = value[0];
    if (q === '"' || q === "'") {
      const end = value.indexOf(q, 1);
      return end >= 0 ? value.slice(1, end) : null;
    }
    const end = value.search(/[\s>]/);
    return end >= 0 ? value.slice(0, end) : value;
  }
}

const tagHasClass = (tag, classes) => {
  const value = tagAttr(tag, "class");
  return value ? value.split(/\s+/).some((c) => classes.includes(c)) : false;
};

const DDG_TITLE_CLASSES = ["result-link", "result__a"];
const DDG_SNIPPET_CLASSES = ["result-snippet", "result__snippet"];

function openTags(body, name) {
  const out = [];
  const needle = `<${name}`;
  let from = 0;
  while (true) {
    const found = body.indexOf(needle, from);
    if (found < 0) break;
    const start = found;
    const after = start + needle.length;
    from = after;
    const next = body[after];
    if (!(next === undefined || /\s/.test(next) || next === ">")) continue;
    const end = body.indexOf(">", after);
    if (end < 0) break;
    out.push([start, end + 1]);
  }
  return out;
}

/** Pull the uddg= target out of a DDG redirect href, or pass through. */
export function resolveDdgHref(href) {
  const decoded = decodeEntities(href);
  const full = decoded.startsWith("//") ? `https:${decoded}` : decoded;
  try {
    const parsed = new URL(full, "https://duckduckgo.com");
    const target = parsed.searchParams.get("uddg");
    if (target) return target;
    return parsed.toString();
  } catch {
    return full;
  }
}

/** DuckDuckGo's own links (ads, redirects that kept no target) are not results. */
const isDdgOwnLink = (url) => {
  try {
    const parsed = new URL(url);
    return /(^|\.)duckduckgo\.com$/.test(parsed.hostname) || parsed.pathname.endsWith("/y.js");
  } catch {
    return true;
  }
};

/** A URL in a form that two copies of the same page share. */
export function normalizeResultUrl(url) {
  try {
    const parsed = new URL(url);
    parsed.hash = "";
    parsed.hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    let text = parsed.toString();
    if (text.endsWith("/")) text = text.slice(0, -1);
    return text;
  } catch {
    return String(url);
  }
}

/** Parse a DuckDuckGo results page (the lite table or the full HTML). */
export function parseDdgHtml(body, limit) {
  const lowered = body.toLowerCase();
  if (lowered.includes("anomaly-modal") || lowered.includes("unusual traffic") || lowered.includes("bots use duckduckgo too")) {
    throw new AppError(
      "WEB_RATE_LIMITED",
      "DuckDuckGo blocked this search with a robot check. Try again in a little while, or use another provider (Automatic tries the others).",
      { retryable: true },
    );
  }
  const anchors = openTags(body, "a").filter(([start, end]) => tagHasClass(body.slice(start, end), DDG_TITLE_CLASSES));
  const hits = [];
  for (let i = 0; i < anchors.length && hits.length < limit; i += 1) {
    const [start, openEnd] = anchors[i];
    const tag = body.slice(start, openEnd);
    const href = tagAttr(tag, "href");
    if (!href) continue;
    const close = body.indexOf("</a>", openEnd);
    if (close < 0) continue;
    const title = decodeEntities(stripTags(body.slice(openEnd, close))).trim();
    const windowEnd = i + 1 < anchors.length ? anchors[i + 1][0] : body.length;
    const windowStart = close + 4;
    let snippet = "";
    if (windowStart < windowEnd) {
      const window = body.slice(windowStart, windowEnd);
      let best = null;
      for (const name of ["td", "div", "a", "span"]) {
        for (const [s, e] of openTags(window, name)) {
          if (tagHasClass(window.slice(s, e), DDG_SNIPPET_CLASSES) && (best === null || s < best[0])) {
            best = [s, e];
          }
        }
      }
      if (best) {
        const tail = window.slice(best[1]);
        let end = tail.length;
        for (const c of ["</td>", "</div>", "</a>", "</span>"]) {
          const at = tail.indexOf(c);
          if (at >= 0) end = Math.min(end, at);
        }
        snippet = collapseSpace(decodeEntities(stripTags(tail.slice(0, end))));
      }
    }
    const url = resolveDdgHref(href);
    if (title && !isDdgOwnLink(url)) hits.push({ title, url, snippet, source: "duckduckgo" });
  }
  return hits;
}

/** The text of an MCP tools/call answer, JSON or SSE. */
export function parseMcpResult(body) {
  const trimmed = body.trim();
  let message;
  if (trimmed.startsWith("{")) {
    try {
      message = JSON.parse(trimmed);
    } catch {
      throw webError("The search service sent an answer LocalAide could not read.");
    }
  } else {
    let found = null;
    for (const line of trimmed.split("\n")) {
      if (!line.startsWith("data:")) continue;
      try {
        const value = JSON.parse(line.slice(5).trim());
        if (value?.result || value?.error) found = value;
      } catch {
        /* not a JSON frame */
      }
    }
    if (!found) throw webError("The search service sent an empty answer.");
    message = found;
  }
  if (message.error) {
    const text = message.error.message ?? "unknown error";
    if (String(text).toLowerCase().includes("rate")) {
      throw new AppError("WEB_RATE_LIMITED", "The free search limit is used up for now. Wait a little, or add a key in Settings → Web search.");
    }
    throw webError(`The search service said: ${text}`);
  }
  const result = message.result ?? {};
  const text = Array.isArray(result.content)
    ? result.content.filter((p) => typeof p?.text === "string").map((p) => p.text).join("\n")
    : "";
  if (result.isError === true) {
    const lower = text.toLowerCase();
    if (lower.includes("rate limit") || lower.includes("429") || (lower.includes("free") && lower.includes("limit"))) {
      throw new AppError("WEB_RATE_LIMITED", "The free search limit is used up for now. Wait a little, or add a key in Settings → Web search.");
    }
    throw webError(`The search service said: ${text.slice(0, 300)}`);
  }
  return text;
}

const truncateChars = (s, max) =>
  [...s].length <= max ? s : `${[...s.slice(0, max)].join("").trimEnd()}…`;

/** Exa MCP search output: JSON with results, or Title:/URL: lines. */
export function parseExaMcpSearch(text, limit) {
  try {
    const json = JSON.parse(text.trim());
    if (Array.isArray(json?.results)) {
      return json.results.slice(0, limit).map((r) => {
        const url = r.url;
        const title = r.title?.trim() ? r.title.trim() : url;
        const snippet =
          r.summary ?? r.text ?? (Array.isArray(r.highlights) ? r.highlights.filter((h) => typeof h === "string").join(" … ") : "");
        return { title, url, snippet: truncateChars(collapseSpace(snippet), 400), source: "exa" };
      }).filter((h) => h.url);
    }
  } catch {
    /* the plain-text form follows */
  }
  const hits = [];
  let title = null;
  let url = null;
  let snippet = "";
  const flush = () => {
    if (url) {
      hits.push({ title: title ?? url, url, snippet: truncateChars(collapseSpace(snippet), 400), source: "exa" });
    }
    title = null;
    url = null;
    snippet = "";
  };
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith("Title:")) {
      flush();
      title = line.slice(6).trim();
    } else if (line.startsWith("URL:")) {
      url = line.slice(4).trim();
    } else if (line.startsWith("Published") || line.startsWith("Author") || line.startsWith("ID:")) {
      continue;
    } else if (line && url && snippet.length < 600) {
      const textPart = line.startsWith("Text:")
        ? line.slice(5)
        : line.startsWith("Highlights:")
          ? line.slice(11)
          : line.startsWith("Summary:")
            ? line.slice(8)
            : line;
      snippet += `${textPart.trim()} `;
    }
  }
  flush();
  return hits.slice(0, limit);
}

/** Exa MCP page output: text, optionally led by Title: and URL: lines. */
export function parseExaMcpPage(text, url) {
  let title = null;
  const body = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (title === null && trimmed.startsWith("Title:")) {
      title = trimmed.slice(6).trim();
      continue;
    }
    if (body.length === 0 && (trimmed.startsWith("URL:") || trimmed.startsWith("ID:"))) continue;
    body.push(line);
  }
  let content = body.join("\n").trim();
  if (content.startsWith("Text:")) content = content.slice(5).trim();
  return { title: title || null, url, content };
}

/** Parse a Jina Reader response: JSON mode, or plain text. */
export function parseJinaResponse(body, headerTitle, url) {
  try {
    const root = JSON.parse(body);
    if (typeof root?.code === "number") {
      if (root.code !== 200) {
        throw webError(`Jina Reader could not read that page: ${String(root.readableMessage || root.message || `code ${root.code}`).slice(0, 200)}`);
      }
      const title = root.data?.title || headerTitle || null;
      return { title: title || null, url, content: root.data?.content ?? "" };
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    /* plain text follows */
  }
  return { title: headerTitle || null, url, content: body };
}

/** Parse the Wikipedia REST search response into hits. */
export function parseWikipediaJson(body, limit, base) {
  let root;
  try {
    root = JSON.parse(body);
  } catch (e) {
    throw webError("Wikipedia sent an answer LocalAide could not read.", String(e));
  }
  return (Array.isArray(root?.pages) ? root.pages : []).slice(0, limit).map((e) => {
    const slug = e.key || String(e.title ?? "").replaceAll(" ", "_");
    return {
      url: `${base.replace(/\/+$/, "")}/wiki/${slug}`,
      title: e.title ?? "",
      snippet: decodeEntities(stripTags(e.excerpt ?? "")),
      source: "wikipedia",
    };
  });
}

/** Parse an Exa /search response. */
export function parseExaJson(body, limit) {
  let root;
  try {
    root = JSON.parse(body);
  } catch (e) {
    throw webError("Exa sent an answer LocalAide could not read.", String(e));
  }
  return (Array.isArray(root?.results) ? root.results : []).slice(0, limit).map((e) => ({
    title: e.title ? e.title : e.url,
    url: e.url,
    snippet: [...String(e.text ?? "")].slice(0, 400).join(""),
    source: "exa",
  }));
}

/** Parse a Firecrawl /v2/search response. */
export function parseFirecrawlSearchJson(body, limit) {
  let root;
  try {
    root = JSON.parse(body);
  } catch (e) {
    throw webError("Firecrawl sent an answer LocalAide could not read.", String(e));
  }
  // v2 answers { data: { web: [...] } }; v1 (older self-hosted servers) { data: [...] }.
  const rows = Array.isArray(root?.data) ? root.data : Array.isArray(root?.data?.web) ? root.data.web : [];
  return rows.slice(0, limit).filter((e) => e?.url).map((e) => ({
    title: e.title ? e.title : e.url,
    url: e.url,
    snippet: e.description ?? "",
    source: "firecrawl",
  }));
}

/** Parse a Firecrawl /v2/scrape response into a page. */
export function parseFirecrawlScrapeJson(body, url) {
  let root;
  try {
    root = JSON.parse(body);
  } catch (e) {
    throw webError("Firecrawl sent an answer LocalAide could not read.", String(e));
  }
  const markdown = root?.data?.markdown;
  if (typeof markdown !== "string") {
    throw webError("Firecrawl returned no page text for that address.");
  }
  return { title: root.data?.metadata?.title ?? null, url, content: markdown };
}

// ---- Reading a page on this computer -----------------------------------

/** Tags whose whole content is never page text. */
const DROP_BLOCKS = /<(script|style|noscript|template|svg|canvas|iframe|object|head|nav|footer|form|select|button)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

/**
 * Turns an HTML page into readable text: the main/article part when the
 * page marks one, headings and list items on their own lines, links kept
 * as their words. Small and dependency-free; good enough for a model.
 */
export function htmlToText(html) {
  const source = String(html ?? "");
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source);
  const title = titleMatch ? collapseSpace(decodeEntities(stripTags(titleMatch[1]))) : null;
  let body = source.replace(/<!--[\s\S]*?-->/g, "");
  const main = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/i.exec(body);
  if (main && stripTags(main[2]).trim().length > 400) body = main[2];
  else {
    const bodyMatch = /<body\b[^>]*>([\s\S]*?)(<\/body\s*>|$)/i.exec(body);
    if (bodyMatch) body = bodyMatch[1];
  }
  body = body.replace(DROP_BLOCKS, " ");
  body = body
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${"#".repeat(Number(level))} `)
    .replace(/<\/h[1-6]\s*>/gi, "\n\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|main|ul|ol|table|tr|blockquote|pre|header|aside|dl|dd|dt|figure|figcaption)\s*>/gi, "\n\n")
    .replace(/<(td|th)\b[^>]*>/gi, " | ");
  const text = decodeEntities(stripTags(body))
    .split("\n")
    .map((line) => line.replace(/[ \t\f\v\u00a0]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { title: title || null, content: text };
}

const MAX_REDIRECTS = 5;

/**
 * Reads a public page straight from this computer: every hop of a redirect
 * is checked to be a public address (DNS included) before it is fetched.
 * Text, HTML, JSON, XML and markdown are read; other files are refused.
 */
async function readDirect(target, signal) {
  let current = target;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = validateCrawlUrl(current);
    await assertPublicAddress(parsed.hostname);
    const response = await fetchUrl(parsed.toString(), {
      redirect: "manual",
      signal,
      headers: {
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5",
        "Accept-Language": "en;q=0.9,*;q=0.5",
      },
    });
    if (response.status >= 300 && response.status < 400 && response.headers.get("location")) {
      response.body?.cancel?.().catch(() => {});
      current = new URL(response.headers.get("location"), parsed).toString();
      continue;
    }
    checkStatus(response.status, parsed.host);
    const type = (response.headers.get("content-type") ?? "").toLowerCase();
    const textual = !type || /text\/|json|xml|markdown|javascript/.test(type);
    if (!textual) {
      response.body?.cancel?.().catch(() => {});
      throw webError(`That address is a ${type.split(";")[0]} file, not a page LocalAide can read as text.`);
    }
    const raw = await readCapped(response, { truncate: true });
    if (type.includes("html") || (!type && /<html|<body/i.test(raw.slice(0, 2000)))) {
      const page = htmlToText(raw);
      return { title: page.title, url: parsed.toString(), content: page.content };
    }
    return { title: null, url: parsed.toString(), content: raw };
  }
  throw webError("That address redirected too many times.");
}

// ---- The engine --------------------------------------------------------

/** One Exa MCP tool call: initialize, the notification, then tools/call. */
async function mcpCall(base, tool, args, signal) {
  const url = `${base.replace(/\/+$/, "")}/mcp?tools=web_search_advanced_exa,web_fetch_exa`;
  const post = async (payload, session) => {
    const response = await fetchUrl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(session ? { "Mcp-Session-Id": session } : {}),
      },
      body: JSON.stringify(payload),
      signal,
    });
    const sessionId = response.headers.get("mcp-session-id");
    const body = response.ok ? await readCapped(response) : "";
    return { status: response.status, session: sessionId, body };
  };
  const init = await post(
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "LocalAide", version: "0.3" } },
    },
    null,
  );
  checkStatus(init.status, "Exa");
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }, init.session).catch(() => {});
  const call = await post(
    { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } },
    init.session,
  );
  checkStatus(call.status, "Exa");
  return parseMcpResult(call.body);
}

async function searchOne(provider, query, limit, keys, signal) {
  let hits;
  switch (provider) {
    case "duckduckgo": {
      const form = new URLSearchParams({ q: query });
      const response = await fetchUrl(`${BASES.ddg}/lite/`, {
        method: "POST",
        headers: { Accept: "text/html", "Content-Type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        signal,
      });
      // DuckDuckGo answers a robot check with 202 and a page without results.
      if (response.status === 202) {
        response.body?.cancel?.().catch(() => {});
        throw new AppError("WEB_RATE_LIMITED", "DuckDuckGo is limiting searches from this computer right now. Try again in a little while.", { retryable: true });
      }
      checkStatus(response.status, "DuckDuckGo");
      hits = parseDdgHtml(await readCapped(response), limit);
      break;
    }
    case "wikipedia": {
      const { body } = await getJson(
        `${BASES.wikipedia}/w/rest.php/v1/search/page?q=${encodeURIComponent(query)}&limit=${limit}`,
        "application/json",
        signal,
      );
      hits = parseWikipediaJson(body, limit, BASES.wikipedia);
      break;
    }
    case "exa": {
      const key = keyFor(keys, "exa");
      if (key) {
        const response = await postJson(
          `${BASES.exa}/search`,
          { "x-api-key": key },
          JSON.stringify({ query, numResults: limit, contents: { text: { maxCharacters: 500 } } }),
          signal,
        );
        hits = parseExaJson(response, limit);
      } else {
        const text = await mcpCall(BASES.exaMcp, "web_search_advanced_exa", {
          query,
          numResults: limit,
          textMaxCharacters: 500,
        }, signal);
        hits = parseExaMcpSearch(text, limit);
      }
      break;
    }
    case "firecrawl": {
      const base = firecrawlBase(keys, BASES.firecrawl);
      const auth = keyFor(keys, "firecrawl");
      const response = await postJson(
        `${base}/v2/search`,
        auth ? { Authorization: `Bearer ${auth}` } : {},
        JSON.stringify({ query, limit }),
        signal,
      );
      hits = parseFirecrawlSearchJson(response, limit);
      break;
    }
    default:
      throw new AppError("WEB_UNKNOWN_PROVIDER", `'${provider}' cannot search the web.`);
  }
  // Results become links the user can open, so only plain public http(s)
  // links are kept, each page once.
  const seen = new Set();
  return hits
    .filter((hit) => {
      try {
        validateCrawlUrl(hit.url);
      } catch {
        return false;
      }
      const key = normalizeResultUrl(hit.url);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((hit) => ({ ...hit, snippet: String(hit.snippet ?? ""), source: provider }));
}

const canDo = (id, what) => PROVIDER_TABLE.some((p) => p.id === id && p.supports.split("+").includes(what));

/**
 * The order Automatic searches in: providers the user set up with a key or
 * their own server come first, then the keyless ones.
 */
export function autoSearchOrder(keys) {
  const order = [];
  if (keyFor(keys, "exa")) order.push("exa");
  if (prefersFirecrawl(keys)) order.push("firecrawl");
  for (const id of AUTO_SEARCH_ORDER) if (!order.includes(id)) order.push(id);
  return order;
}

const labelOf = (id) => PROVIDER_TABLE.find((p) => p.id === id)?.label ?? id;
const isStop = (e) => e?.name === "AbortError" || e?.code === "CANCELLED";

/** One message from several provider failures. */
function combinedError(errors, what) {
  if (errors.length === 0) return webError(`No ${what} provider could be tried.`);
  if (errors.length === 1) return errors[0].error;
  const limited = errors.every(({ error }) => error?.code === "WEB_RATE_LIMITED");
  const text = errors.map(({ id, error }) => `${labelOf(id)}: ${error?.message ?? error}`).join(" · ");
  return new AppError(limited ? "WEB_RATE_LIMITED" : "WEB_FAILED", `Every ${what} provider failed. ${text}`.slice(0, 900), { retryable: true });
}

/**
 * Search the web with the chosen provider. "auto" walks the providers in
 * order and returns the first that has results. `fallback` lets a chosen
 * provider that fails hand over to Automatic (the chat's tools use it; the
 * Search screen shows the chosen provider's own error).
 */
export async function searchWeb(providerName, query, limit, keys = webKeys(), { signal, fallback = false } = {}) {
  if (!knownProvider(providerName)) {
    throw new AppError("WEB_UNKNOWN_PROVIDER", `'${providerName}' is not a web search provider this build knows.`);
  }
  const text = String(query ?? "").trim();
  if (!text) throw AppError.invalidInput("Enter something to search for.");
  const cap = Math.max(1, Math.min(20, Math.trunc(Number(limit)) || 8));
  const errors = [];
  if (providerName !== "auto" && canDo(providerName, "search")) {
    try {
      return await searchOne(providerName, text, cap, keys, signal);
    } catch (e) {
      if (!fallback || isStop(e)) throw e;
      errors.push({ id: providerName, error: e });
    }
  }
  // Automatic: the first provider with results wins. A provider that
  // answered with no results is an answer too, so "no results" is not an error.
  let answered = false;
  for (const id of autoSearchOrder(keys)) {
    if (errors.some((x) => x.id === id)) continue;
    try {
      const hits = await searchOne(id, text, cap, keys, signal);
      answered = true;
      if (hits.length) return hits;
    } catch (e) {
      if (isStop(e)) throw e;
      errors.push({ id, error: e });
    }
  }
  if (answered) return [];
  throw combinedError(errors, "search");
}

/**
 * Read one page as text. "auto" tries the configured reader first, then
 * Firecrawl when it is set up, Jina Reader, Exa, and finally this computer
 * itself. A reader that returns an empty page counts as a failure.
 */
export async function readPage(url, providerName = "auto", keys = webKeys(), { signal } = {}) {
  const checked = validateCrawlUrl(url);
  const target = checked.toString();
  const readWith = async (provider) => {
    switch (provider) {
      case "firecrawl": {
        const base = firecrawlBase(keys, BASES.firecrawl);
        const auth = keyFor(keys, "firecrawl");
        const response = await postJson(
          `${base}/v2/scrape`,
          auth ? { Authorization: `Bearer ${auth}` } : {},
          JSON.stringify({ url: target, formats: ["markdown"], onlyMainContent: true }),
          signal,
        );
        return parseFirecrawlScrapeJson(response, target);
      }
      case "jina": {
        const { body, title } = await getJson(`${BASES.jina}/${target}`, "application/json", signal);
        return parseJinaResponse(body, title, target);
      }
      case "exa": {
        const text = await mcpCall(BASES.exaMcp, "web_fetch_exa", { urls: [target], maxCharacters: 20000 }, signal);
        return parseExaMcpPage(text, target);
      }
      case "direct":
        return readDirect(target, signal);
      default:
        throw new AppError("WEB_UNKNOWN_PROVIDER", `'${provider}' cannot read pages. Use Firecrawl, Jina Reader, Exa or Direct.`);
    }
  };
  const explicit = providerName && providerName !== "auto";
  const configured = loadConfig().web_search?.provider;
  const order = [];
  if (explicit) order.push(providerName);
  else {
    if (configured && configured !== "auto" && canDo(configured, "crawl")) order.push(configured);
    if (prefersFirecrawl(keys)) order.push("firecrawl");
    order.push("jina", "exa", "direct");
  }
  const errors = [];
  for (const id of [...new Set(order)]) {
    try {
      const page = await readWith(id);
      if (!String(page?.content ?? "").trim()) throw webError(`${labelOf(id)} returned an empty page.`);
      return page;
    } catch (e) {
      if (isStop(e)) throw e;
      // An address that is private or malformed fails the same everywhere.
      if (e?.code === "INVALID_INPUT") throw e;
      errors.push({ id, error: e });
      if (explicit) break;
    }
  }
  throw combinedError(errors, "page reading");
}

/** The provider table with the local key/default state, for Settings. */
export function webProviders() {
  const cfg = loadConfig();
  const keys = webKeys();
  const def = defaultProvider(cfg);
  return PROVIDER_TABLE.map((p) => ({
    id: p.id,
    label: p.label,
    needs_key: p.needs_key,
    takes_key: p.takes_key,
    supports: p.supports,
    note: p.note,
    base_url: p.id === "firecrawl" ? (keys.firecrawl_base_url || null) : null,
    key_set: keyFor(keys, p.id) !== null,
    is_default: p.id === def,
  }));
}

/** Store or clear a provider API key. Blank clears the slot. */
export function setWebKey(provider, key) {
  const value = key?.trim() || null;
  if (value && value.length > 500) {
    throw AppError.invalidInput("That API key is too long.");
  }
  updateConfig((cfg) => {
    if (provider === "exa") cfg.web_search.exa_api_key = value;
    else if (provider === "firecrawl") cfg.web_search.firecrawl_api_key = value;
    else throw new AppError("WEB_UNKNOWN_PROVIDER", `'${provider}' does not take an API key.`);
  });
}

/** Pick the provider used when the user searches without choosing one. */
export function setWebDefault(provider) {
  if (!knownProvider(provider)) {
    throw new AppError("WEB_UNKNOWN_PROVIDER", `'${provider}' is not a web search provider this build knows.`);
  }
  if (provider !== "auto" && !canDo(provider, "search")) {
    throw AppError.invalidInput(`${labelOf(provider)} only reads pages, so it cannot be the search provider.`);
  }
  updateConfig((cfg) => {
    cfg.web_search.provider = provider;
  });
}

/** Point Firecrawl at a server the user runs; null clears it. */
export function setFirecrawlUrl(url) {
  const value = url?.trim().replace(/\/+$/, "") || null;
  if (value) {
    const parsed = new URL(value);
    const loopback =
      parsed.hostname === "localhost" ||
      /^127\./.test(parsed.hostname) ||
      parsed.hostname === "[::1]";
    if (parsed.protocol === "http:" && !loopback) {
      throw AppError.invalidInput(
        "Plain HTTP is only allowed for addresses on this machine (127.0.0.1 or localhost). Use HTTPS for any remote provider.",
      );
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw AppError.invalidInput("The Firecrawl address must start with http:// or https://.");
    }
  }
  updateConfig((cfg) => {
    cfg.web_search.firecrawl_base_url = value;
  });
}
