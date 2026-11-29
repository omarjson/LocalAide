// The guest view for one shared thread. Everything shown is built with
// textContent, so nothing from a conversation can run as code. The guest
// token comes from the link's ?g= part and goes in the API path; it is
// never sent anywhere else. A guest reads this one thread and replies —
// the owner's computer answers, with read-only tools only.
(() => {
  "use strict";
  const root = document.getElementById("root");
  const token = new URLSearchParams(location.search).get("g") || "";

  const h = (tag, attrs = {}, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "text") el.textContent = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    return el;
  };

  const center = (title, text) => {
    root.className = "center";
    root.replaceChildren(h("div", { class: "card" }, h("div", { class: "brand-mark centered" }, "L"), h("h2", { text: title }), h("p", { text: text })));
  };

  // Plain text into paragraphs, code blocks and inline code.
  const rich = (text) => {
    const out = [];
    const parts = String(text || "").split(/```[^\n]*\n?/);
    parts.forEach((chunk, i) => {
      if (i % 2 === 1) { out.push(h("pre", {}, h("code", { text: chunk.replace(/\n$/, "") }))); return; }
      for (const para of chunk.split(/\n{2,}/)) {
        if (!para.trim()) continue;
        const p = h("p");
        para.split(/(`[^`]+`|\*\*[^*]+\*\*)/).forEach((bit) => {
          if (/^`[^`]+`$/.test(bit)) p.append(h("code", { text: bit.slice(1, -1) }));
          else if (/^\*\*[^*]+\*\*$/.test(bit)) p.append(h("strong", { text: bit.slice(2, -2) }));
          else {
            const lines = bit.split("\n");
            lines.forEach((l, j) => { p.append(l); if (j < lines.length - 1) p.append(h("br")); });
          }
        });
        out.push(p);
      }
    });
    return out;
  };

  const api = async (path, opts = {}) => {
    const res = await fetch(path, { ...opts, headers: { "Content-Type": "application/json", ...(opts.headers || {}) } });
    if (!res.ok) {
      let msg = `The assistant answered ${res.status}.`;
      try { msg = (await res.json()).error || msg; } catch { /* not JSON */ }
      throw new Error(msg);
    }
    return res;
  };
  const stream = async (path, body, onEvent) => {
    const res = await api(path, { method: "POST", body: JSON.stringify(body) });
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line) { try { onEvent(JSON.parse(line)); } catch { /* skip a broken line */ } }
      }
    }
  };

  let thread = null; // { id, title, messages, expires_at, replies_used, replies_max }
  let busy = false;
  const els = {};

  const expiresText = () => {
    if (!thread?.expires_at) return "";
    const left = thread.expires_at * 1000 - Date.now();
    if (left <= 0) return "expired";
    const hours = Math.floor(left / 3600000);
    if (hours >= 1) return `expires in ${hours} h`;
    return `expires in ${Math.max(1, Math.round(left / 60000))} min`;
  };

  const renderThread = () => {
    els.title.textContent = thread ? thread.title || "Shared conversation" : "Shared conversation";
    els.meta.textContent = thread ? `${expiresText()} · ${thread.replies_used} of ${thread.replies_max} replies used` : "";
    els.col.replaceChildren();
    const msgs = thread ? thread.messages : [];
    if (msgs.length === 0) els.col.append(h("div", { class: "empty", text: "Nothing here yet. Say hello — the owner answers." }));
    for (const m of msgs) {
      if (m.role === "user") {
        const box = h("div", { class: "msg-user", dir: "auto", text: m.content });
        if (m.guest) box.append(h("div", { class: "guest-tag", text: "Guest" }));
        els.col.append(box);
      } else {
        const box = h("div", { class: "msg-ai", dir: "auto" });
        box.append(...rich(m.content));
        els.col.append(box);
      }
    }
    els.log.scrollTop = els.log.scrollHeight;
    const out = thread && thread.replies_used >= thread.replies_max;
    els.input.disabled = busy || out;
    els.send.disabled = busy || out;
    els.input.placeholder = out ? "This link has used all its replies." : "Reply — the owner answers";
  };

  const load = async () => {
    const res = await api(`/api/guest/${encodeURIComponent(token)}/thread`);
    thread = await res.json();
    renderThread();
  };

  const send = async (text) => {
    text = (text ?? els.input.value).trim();
    if (!text || busy) return;
    els.input.value = "";
    els.err.textContent = "";
    thread.messages.push({ role: "user", content: text, guest: true, ts: Date.now() });
    const answer = { role: "assistant", content: "", ts: Date.now() };
    thread.messages.push(answer);
    renderThread();
    const box = els.col.lastElementChild;
    box.replaceChildren(h("div", { class: "meta", text: "Thinking…" }));
    busy = true;
    els.send.disabled = true;
    els.input.disabled = true;
    let textEl = null;
    const textPart = () => {
      if (!textEl) { textEl = h("div"); box.append(textEl); }
      return textEl;
    };
    try {
      await stream(`/api/guest/${encodeURIComponent(token)}/reply`, { message: text }, (ev) => {
        const p = ev.payload || {};
        if (box.firstChild && box.firstChild.className === "meta" && ev.type !== "status" && ev.type !== "job") box.firstChild.remove();
        if (ev.type === "token") { answer.content += p.token; textPart().replaceChildren(...rich(answer.content)); }
        else if (ev.type === "tool_call") { box.append(h("div", { class: "meta", text: p.title ? `Looking things up: ${p.title}` : "Looking things up…" })); }
        else if (ev.type === "question") {
          const wrap = h("div", { class: "opts" });
          for (const label of p.options ?? []) {
            wrap.append(h("button", { class: "opt", type: "button", text: label, onclick: (e) => { wrap.querySelectorAll("button").forEach((b) => { b.disabled = true; }); void send(label); } }));
          }
          box.append(h("p", {}, h("strong", { text: p.question })), wrap);
        } else if (ev.type === "error") { box.append(h("p", { class: "meta", style: "color:var(--bad)", text: p.error })); }
        els.log.scrollTop = els.log.scrollHeight;
      });
    } catch (e) {
      box.append(h("p", { class: "meta", style: "color:var(--bad)", text: e.message }));
    } finally {
      busy = false;
      // Re-read the thread: the server saved both messages, with the
      // reply count, so the count on screen stays true.
      try { await load(); } catch { renderThread(); }
    }
  };

  const build = () => {
    root.className = "app";
    els.title = h("h1", { text: "Shared conversation" });
    els.meta = h("span", { class: "pill", text: "" });
    els.log = h("div", { class: "log" });
    els.col = h("div", { class: "col" });
    els.log.append(els.col);
    els.input = h("textarea", { rows: "1", placeholder: "Reply — the owner answers", "aria-label": "Message", dir: "auto", oninput: () => { els.input.style.height = "auto"; els.input.style.height = `${Math.min(els.input.scrollHeight, 200)}px`; }, onkeydown: (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); void send(); } } });
    els.send = h("button", { class: "send", type: "button", "aria-label": "Send", text: "↑", onclick: () => void send() });
    els.err = h("p", { class: "err", hidden: true });
    const main = h("main", {},
      h("header", {}, els.title, els.meta, h("button", { class: "btn", type: "button", onclick: () => void load().catch((e) => { els.err.hidden = false; els.err.textContent = e.message; }), text: "Refresh" })),
      els.log,
      els.err,
      h("div", { class: "composer" }, h("div", { class: "box" }, els.input, els.send), h("div", { class: "note", text: "You are a guest on the owner's computer. Only this conversation is shared, and your replies are answered there." })));
    root.replaceChildren(main);
    renderThread();
  };

  (async () => {
    if (!token) { center("This guest link needs its code", "Open the full link the owner gave you."); return; }
    try {
      build();
      await load();
    } catch (e) {
      center("This guest link did not open", e.message);
    }
  })();
})();
