import { useEffect, useState } from "react";
import type { Cloud } from "./client";
import {
  approveChatGpt, chatGptDenial, disconnectChatGpt, refreshChatGpt, type ChatGptStatus,
} from "./chatgptTodo";

export function ChatGptConsent({ cloud, request }: { cloud: Cloud; request: Record<string, string> | null }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <main className="login-page">
    <section className="login-card">
      <h1>Connect JNotes to ChatGPT</h1>
      {request ? <>
        <p>Share the titles, flags, and repeat status of all current and future active Personal tasks. ChatGPT gets read-only access for 90 days.</p>
        <p>Disconnect at any time in Personal Settings → ChatGPT access.</p>
        <div className="auth-links">
          <button className="primary" disabled={busy} onClick={() => {
            setBusy(true);
            setError("");
            void approveChatGpt(cloud, request).catch((reason: Error) => {
              setError(reason.message);
              setBusy(false);
            });
          }}>Approve read access</button>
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
    <p>Share active Personal task titles, flags, and repeat status through a private, read-only connection.</p>
    <p>{status?.linked
      ? status.cursor === status.highWater ? "Connected" : "Connected · awaiting the latest sync"
      : status?.grant ? "Waiting for ChatGPT to finish connecting" : status ? "Disconnected" : "Checking connection…"}</p>
    {!status?.linked && <p>In ChatGPT on the web, add the custom MCP server <code>{window.location.origin}/mcp</code> with OAuth and Client ID Metadata.</p>}
    {status?.linked && <button disabled={busy} onClick={() => void manage("refresh")}>Refresh shared tasks</button>}
    {status?.grant && <button disabled={busy} onClick={() => void manage("disconnect")}>Disconnect ChatGPT</button>}
    {message && <p role="status">{message}</p>}
  </>;
}
