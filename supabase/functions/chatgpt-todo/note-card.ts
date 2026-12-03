export const cardHtml = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font: 15px system-ui, sans-serif; }
  body { margin: 0; padding: 16px; }
  h2 { margin: 0 0 10px; font-size: 1.05rem; }
  p { margin: 8px 0; overflow-wrap: anywhere; }
  .buttons { display: flex; flex-wrap: wrap; gap: 8px; margin: 12px 0; }
  button, a { font: inherit; color: inherit; }
  button { border: 1px solid GrayText; border-radius: 8px; padding: 7px 12px; background: Canvas; cursor: pointer; }
  button.primary { background: #24643c; border-color: #24643c; color: #fff; }
  button:disabled { opacity: .65; cursor: default; }
  [hidden] { display: none !important; }
</style>
</head>
<body>
  <h2>JNotes · Note access request</h2>
  <p><strong id="title"></strong></p>
  <p id="permission"></p>
  <p id="status" role="status">Loading the request…</p>
  <div class="buttons" id="decision" hidden>
    <button id="once" class="primary">Allow once</button>
    <button id="hour">Allow for 1 hour</button>
    <button id="deny">Deny</button>
  </div>
  <div class="buttons">
    <button id="pair" hidden>Set up in-chat approval</button>
    <button id="check" hidden>Check pairing</button>
    <button id="revoke" hidden>End access</button>
  </div>
  <p id="pairing" hidden>Enter this code in JNotes to pair this ChatGPT browser: <strong id="code"></strong></p>
  <p><a id="setup" target="_blank" rel="noopener noreferrer" hidden>Open JNotes pairing</a></p>
  <p><a id="fallback" target="_blank" rel="noopener noreferrer" hidden>Review on the JNotes website</a></p>
<script>
(() => {
  const origin = "https://j4notes.pages.dev";
  const storageKey = "jnotes.note-approval-pair";
  const $ = (id) => document.getElementById(id);
  const pendingKey = storageKey + ".pending";
  let request, pairing, pendingPair;
  let counter = 0;
  const callbacks = new Map();
  try {
    pairing = JSON.parse(localStorage.getItem(storageKey));
    pendingPair = JSON.parse(localStorage.getItem(pendingKey));
    if (pendingPair?.expires <= Date.now()) {
      localStorage.removeItem(pendingKey);
      pendingPair = null;
    }
  } catch {}
  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent || data?.jsonrpc !== "2.0") return;
    if (data.method === "ui/notifications/tool-result") setRequest(data.params?.structuredContent);
    if (callbacks.has(data.id)) {
      const callback = callbacks.get(data.id);
      callbacks.delete(data.id);
      if (data.error) callback.reject(new Error("ChatGPT could not complete this request."));
      else callback.resolve(data.result);
    }
  });
  function notify(method, params) {
    window.parent.postMessage({ jsonrpc: "2.0", method, params }, "*");
  }
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++counter;
      callbacks.set(id, { resolve, reject });
      window.parent.postMessage({ jsonrpc: "2.0", method, params, id }, "*");
      setTimeout(() => {
        if (callbacks.delete(id)) reject(new Error("ChatGPT did not respond. Use the JNotes website for this request."));
      }, 8000);
    });
  }
  const resize = () => notify("ui/notifications/size-changed", { height: document.documentElement.scrollHeight });
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(resize).observe(document.body);
  function setRequest(data) {
    if (!data?.approvalId || (request && request.approvalId === data.approvalId)) return;
    request = data;
    $("title").textContent = data.title;
    $("permission").textContent = data.permission === "append"
      ? "Read + write (append only). Existing text is preserved." : "Read only.";
    $("fallback").href = origin + "/chatgpt/note-access?id=" + encodeURIComponent(data.approvalId);
    $("fallback").hidden = false;
    if (pairing) void refresh();
    else needsPair();
  }
  function showPairing() {
    $("code").textContent = pendingPair.code;
    $("setup").href = origin + "/chatgpt/note-access?pair=" + encodeURIComponent(pendingPair.id);
    $("setup").hidden = $("pairing").hidden = $("check").hidden = false;
    $("status").textContent = "Finish pairing in JNotes, then return here.";
  }
  function needsPair() {
    $("status").textContent = "Pair this ChatGPT browser once to approve requests here.";
    $("pair").hidden = false;
    $("decision").hidden = true;
    $("revoke").hidden = true;
    if (pendingPair) showPairing();
  }
  async function post(action, fields = {}, credentials = pairing) {
    const response = await fetch(origin + "/chatgpt/note-card", {
      method: "POST", credentials: "omit", cache: "no-store", redirect: "error",
      headers: { Authorization: "Bearer " + credentials.secret, "Content-Type": "application/json" },
      body: JSON.stringify({ action, pair: credentials.id, id: request.approvalId, ...fields }),
    });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Could not reach JNotes. Try again or open the JNotes website.");
    return response.json();
  }
  function show(data) {
    if (!data) return needsPair();
    $("pair").hidden = true;
    $("decision").hidden = data.status !== "pending";
    $("revoke").hidden = data.status !== "approved";
    const isAppend = data.mode === "append" || request.permission === "append";
    $("status").textContent = {
      pending: isAppend ? "Allow one read and one append, or allow both for one hour." : "Allow one read, or allow reads for one hour.",
      approved: "Approved until " + new Date(data.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) + ". JNotes will process note actions as it syncs.",
      declined: "Request denied.", denied: "Request denied.", expired: "This request expired.",
      revoked: "Access ended.", changed: "This note changed before approval. Ask for a new request.",
      disabled: "Personal note access is disabled in JNotes.",
    }[data.status] ?? "This request is unavailable.";
  }
  function failure(error) { $("status").textContent = error.message || "Could not reach JNotes."; }
  async function refresh() {
    try { show(await post("request")); } catch (error) { failure(error); }
  }
  async function decide(action, decision) {
    const data = await post(action, decision ? { decision } : {});
    show(data);
    if (data?.status === "approved") {
      void call("ui/message", { role: "user", content: [{ type: "text",
        text: "I approved the JNotes access request in the card. Continue with my original request." }] }).catch(() => {});
    }
  }
  function button(id, handler) {
    $(id).addEventListener("click", async () => {
      for (const element of document.querySelectorAll("button")) element.disabled = true;
      try { await handler(); } catch (error) { failure(error); }
      finally { for (const element of document.querySelectorAll("button")) element.disabled = false; }
    });
  }
  button("once", () => decide("decide", "once"));
  button("hour", () => decide("decide", "hour"));
  button("deny", () => decide("decide", "deny"));
  button("revoke", () => decide("revoke"));
  const b64url = (bytes) => btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  button("pair", async () => {
    const secret = b64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret))));
    const response = await call("tools/call", { name: "begin_jnotes_card_pairing", arguments: { challenge } });
    const data = response?.structuredContent;
    if (data?.status !== "pending" || !data.id) throw new Error("Could not start pairing. Try the JNotes website for this approval.");
    pendingPair = { id: data.id, secret, code: challenge.slice(0, 8), expires: Date.now() + 10 * 60 * 1000 };
    try { localStorage.setItem(pendingKey, JSON.stringify(pendingPair)); } catch {}
    $("pair").hidden = true;
    showPairing();
  });
  button("check", async () => {
    const data = await post("pair_status", {}, pendingPair);
    if (data?.status !== "paired") throw new Error("Pairing is awaiting confirmation in JNotes.");
    pairing = pendingPair;
    pendingPair = null;
    try {
      localStorage.setItem(storageKey, JSON.stringify(pairing));
      localStorage.removeItem(pendingKey);
    } catch {}
    $("pairing").hidden = $("setup").hidden = $("check").hidden = true;
    await refresh();
  });
  for (const id of ["setup", "fallback"]) {
    $(id).addEventListener("click", (event) => {
      if (!initialized) return;
      event.preventDefault();
      void call("ui/open-link", { url: event.currentTarget.href }).catch(() => {
        window.open($(id).href, "_blank", "noopener,noreferrer");
      });
    });
  }
  let initialized = false;
  void call("ui/initialize", {
    appInfo: { name: "JNotes note approval", version: "1.0.0" }, appCapabilities: {},
    protocolVersion: "2026-01-26",
  }).then(() => {
    initialized = true;
    notify("ui/notifications/initialized");
    resize();
  }).catch(() => {
    const fallback = window.openai?.toolOutput;
    if (fallback) setRequest(fallback);
    else $("status").textContent = "Open the approval link in your conversation to review this request in JNotes.";
  });
})();
</script>
</body>
</html>
`;
