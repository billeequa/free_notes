import { useEffect, useState } from "react";
import type { Cloud } from "./client";
import { ChatGptNoteSettings } from "./ChatGptNotes";
import {
  approveChatGpt, chatGptDenial, chatGptRequestsWrite, disconnectChatGpt, refreshChatGpt, type ChatGptStatus,
} from "./chatgptTodo";

export function ChatGptConsent({ cloud, request }: { cloud: Cloud; request: Record<string, string> | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shareNotes, setShareNotes] = useState(true);
  const write = !!request && chatGptRequestsWrite(request);
  return <main className="login-page">
    <section className="login-card">
      <h1>Connect JNotes to ChatGPT</h1>
      {request ? <>
        <p>Share the titles, flags, and timestamps of active Personal tasks.</p>
        {write && <p>ChatGPT can create and complete Personal tasks. You approve moves to Trash in chat.</p>}
        <label><input type="checkbox" checked={shareNotes} onChange={(event) => setShareNotes(event.target.checked)} />
          Share Personal note titles and allow new notes
        </label>
        {shareNotes && <p>Approve access to an existing note once in each chat that uses it.</p>}
        <p>Disconnect at any time in Personal Settings → ChatGPT access.</p>
        <div className="auth-links">
          <button className="primary" disabled={busy} onClick={() => {
            setBusy(true);
            setError("");
            void approveChatGpt(cloud, request, shareNotes).catch((reason: Error) => {
              setError(reason.message);
              setBusy(false);
            });
          }}>Connect to ChatGPT</button>
          <button disabled={busy} onClick={() => window.location.replace(chatGptDenial(request))}>Cancel</button>
        </div>
      </> : <p>This connection request is invalid. Start again from the JNotes plugin in ChatGPT.</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  </main>;
}

export function ChatGptSettings({ cloud }: { cloud: Cloud }) {
  const [status, setStatus] = useState<ChatGptStatus>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function load() {
    setStatus(await cloud.rpc<ChatGptStatus>("chatgpt_todo_status"));
  }
  useEffect(() => { void load().catch(() => setMessage("Could not check the connection.")); }, [cloud]);

  async function manage(action: "refresh" | "disconnect") {
    setBusy(true);
    setMessage("");
    try {
      if (action === "disconnect") await disconnectChatGpt(cloud);
      else {
        await cloud.refresh(false);
        await refreshChatGpt(cloud);
      }
      await load();
      setMessage(action === "disconnect" ? "ChatGPT access revoked." : "Checked for synced updates.");
    } catch (error) {
      setMessage((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <>
    <h2>ChatGPT access</h2>
    <p>Share active Personal task titles, flags, and timestamps. Approve each move to Trash in chat.</p>
    <p>{status?.linked
      ? status.cursor === status.highWater ? status.canWrite ? "Connected · can create and complete tasks" : "Connected · read-only" : "Connected · awaiting the latest sync"
      : status?.grant ? "Waiting for ChatGPT to finish connecting" : status ? "Disconnected" : "Checking connection…"}</p>
    {!status?.linked && <p>In ChatGPT on the web, add the custom MCP server <code>{window.location.origin}/mcp</code> with OAuth and Client ID Metadata.</p>}
    {status?.linked && status.directSaves === false && <p>After Android 1.13 syncs once, ChatGPT can save task changes and new notes while your devices are offline.</p>}
    {status?.linked && !status.canWrite && <p>To enable changes, refresh the JNotes plugin in ChatGPT and request a task action.</p>}
    {status?.linked && <button disabled={busy} onClick={() => void manage("refresh")}>Refresh shared tasks</button>}
    {status?.grant && <button disabled={busy} onClick={() => void manage("disconnect")}>Disconnect ChatGPT</button>}
    {message && <p role="status">{message}</p>}
    <ChatGptNoteSettings cloud={cloud} linked={status?.linked ?? false} />
  </>;
}
