export const cardHtml = String.raw`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root { color-scheme: light dark; font: 15px system-ui, sans-serif; }
  body { margin: 0; padding: 16px; }
  h2 { margin: 0 0 8px; font-size: 1.05rem; }
  p, li { margin: 6px 0; overflow-wrap: anywhere; }
  ul { margin: 8px 0; padding-left: 22px; }
  #controls { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  button { font: inherit; color: inherit; border: 1px solid GrayText; border-radius: 8px; padding: 7px 12px; background: Canvas; cursor: pointer; }
  .primary { background: #24643c; border-color: #24643c; color: white; }
  button:disabled { opacity: .65; cursor: default; }
  [hidden] { display: none !important; }
</style>
</head><body>
<h2 id="heading">JNotes approval</h2>
<p id="title"></p>
<ul id="tasks" hidden></ul>
<p id="status" role="status">Loading request…</p>
<div id="controls" hidden>
  <button id="allow" class="primary">Allow</button>
  <button id="deny">Deny</button>
  <button id="revoke" hidden>End access</button>
</div>
<p><a id="fallback" target="_blank" rel="noopener noreferrer" hidden>Review in JNotes</a></p>
<script>
(() => {
  const $ = (id) => document.getElementById(id);
  const callbacks = new Map();
  let next = 0, request, token, busy = false;
  const parentMessage = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  function call(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++next;
      const timer = setTimeout(() => {
        callbacks.delete(id);
        reject(new Error("ChatGPT did not respond. Try again."));
      }, 12000);
      callbacks.set(id, (data) => {
        clearTimeout(timer);
        if (data.error) reject(new Error("The request could not be completed. Try again."));
        else resolve(data.result);
      });
      parentMessage({ id, method, params });
    });
  }
  function show(status) {
    if (!request) return;
    const note = request.approvalKind === "note";
    const pending = status === "pending";
    $("controls").hidden = !(pending && token || note && status === "approved" && token);
    $("allow").hidden = $("deny").hidden = !pending;
    $("revoke").hidden = !note || status !== "approved";
    $("allow").textContent = note ? "Allow" : "Move to Trash";
    $("status").textContent = {
      pending: token ? (note ? (request.accessMode === "hosted" ? "Allow hosted reading and editing in this chat." :
        "Allow reading and editing in this chat when JNotes syncs.") : "Confirm the listed items. You can restore them from JNotes Trash.") :
        "Open the JNotes card in ChatGPT to approve this request.",
      approved: note ? "Read + edit approved for this chat." : "Approved. JNotes will move the items as it syncs.",
      denied: "Request declined.", revoked: "Access ended.", expired: "Request expired.",
      changed: "The record changed. Ask for an updated request.",
      busy: "JNotes is busy. Try again after it syncs.",
    }[status] || "This request is unavailable.";
  }
  function load(data, meta) {
    if (!data?.approvalId || !["note", "trash"].includes(data.approvalKind)) return;
    if (!request || request.approvalId !== data.approvalId) token = undefined;
    request = data;
    token = meta?.jnotesCardToken || token;
    const note = data.approvalKind === "note";
    $("heading").textContent = note ? "Allow Read + edit?" : "Move to Trash?";
    $("title").textContent = note ? (data.title || "Untitled note") + (data.noteId ? " · " + String(data.noteId).slice(0, 8) : "") : "";
    $("tasks").replaceChildren();
    $("tasks").hidden = note;
    for (const task of data.tasks || []) {
      const entry = document.createElement("li");
      const date = new Date(task.createdAt);
      const added = Number.isNaN(date.valueOf()) ? "" : " · added " + date.toLocaleString();
      entry.textContent = task.title + added + " · " + task.id.slice(0, 8) +
        (task.repeating ? " · recurring. Trashing stops future occurrences until restored." : "");
      $("tasks").append(entry);
    }
    if (note && data.approvalUrl) {
      const url = new URL(data.approvalUrl);
      if (url.origin === "https://j4notes.pages.dev" && url.pathname === "/chatgpt/note-access") {
        $("fallback").href = url.href;
        $("fallback").hidden = false;
      }
    } else $("fallback").hidden = true;
    show(data.status);
  }
  function loadLegacy() {
    const info = window.openai;
    const meta = info?.toolResponseMetadata;
    load(info?.toolOutput, meta?.mcp_tool_result?._meta || meta?.call_tool_result?._meta || meta?._meta || meta);
  }
  window.addEventListener("message", ({ source, data }) => {
    if (source !== window.parent || data?.jsonrpc !== "2.0") return;
    if (data.method === "ui/notifications/tool-result") load(data.params?.structuredContent, data.params?._meta);
    if (callbacks.has(data.id)) {
      const callback = callbacks.get(data.id);
      callbacks.delete(data.id);
      callback(data);
    }
  });
  window.addEventListener("openai:set_globals", loadLegacy);
  function button(id, decision) {
    $(id).addEventListener("click", async (event) => {
      if (!event.isTrusted || busy || !token || !request) return;
      busy = true;
      for (const button of $("controls").querySelectorAll("button")) button.disabled = true;
      try {
        const name = "decide_jnotes_approval";
        const args = { approvalId: request.approvalId, kind: request.approvalKind, decision, token };
        const result = window.openai?.callTool
          ? await window.openai.callTool(name, args)
          : await call("tools/call", { name, arguments: args });
        const response = result?.structuredContent || result?.mcp_tool_result?.structuredContent || result?.call_tool_result?.structuredContent;
        const status = response?.status;
        if (status === "busy") {
          $("status").textContent = "JNotes is busy. Try again after it syncs.";
        } else {
          show(status);
          if (request.approvalKind === "trash" && status === "approved" && Array.isArray(response.items)) {
            const applied = response.items.filter((item) => item.status === "applied").length;
            const skipped = response.items.filter((item) => item.status === "skipped").length;
            const queued = response.items.length - applied - skipped;
            $("status").textContent = [applied && "Moved " + applied + " to Trash.", skipped && "Skipped " + skipped + " changed tasks.",
              queued && queued + " waiting to sync."].filter(Boolean).join(" ") || "Trash request approved.";
          }
        }
        if (decision === "allow" && status === "approved") {
          const message = "I approved the JNotes request in the card. Continue with my original request.";
          if (window.openai?.sendFollowUpMessage) void window.openai.sendFollowUpMessage({ prompt: message });
          else void call("ui/message", { role: "user", content: [{ type: "text", text: message }] }).catch(() => {});
        }
      } catch (error) { $("status").textContent = error.message; }
      finally {
        busy = false;
        for (const button of $("controls").querySelectorAll("button")) button.disabled = false;
      }
    });
  }
  button("allow", "allow");
  button("deny", "deny");
  button("revoke", "revoke");
  loadLegacy();
  call("ui/initialize", { appInfo: { name: "JNotes", version: "1.12.0" }, appCapabilities: {}, protocolVersion: "2026-01-26" }).then(() => {
    parentMessage({ method: "ui/notifications/initialized", params: {} });
    if (typeof ResizeObserver === "function") new ResizeObserver(() =>
      parentMessage({ method: "ui/notifications/size-changed", params: { height: document.documentElement.scrollHeight } })).observe(document.body);
  }).catch(() => {});
})();
</script></body></html>`;
