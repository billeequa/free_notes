import { HostedNoteSettings } from "./HostedNoteSettings";
import { useEffect, useState } from "react";
import type { Cloud } from "./client";
import { enableNoteAccess, noteRequest, refreshChatGptNotes,
  type NoteApproval, type NoteHistory, type NoteSyncStatus } from "./chatgptNotes";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const permission = (mode: NoteApproval["mode"]) => ({
  edit: "Read + edit in this chat", append: "Read + append", read: "Read only",
})[mode];
const states: Record<string, string> = {
  pending: "Awaiting approval", approved: "Approved", denied: "Denied", revoked: "Revoked",
  expired: "Expired", disabled: "Personal note access is disabled in Settings.", missing: "Request unavailable.",
  changed: "The note changed. Ask ChatGPT for a fresh request.", read: "Read", ready: "Ready to collect",
  applied: "Saved", queued: "Waiting for JNotes sync",
};

export function ChatGptNoteAccess({ cloud }: { cloud: Cloud }) {
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const id = query.get("id");
  const approvalId = id && uuid.test(id) ? id : null;
  const [approval, setApproval] = useState<NoteApproval>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (approvalId) void noteRequest<NoteApproval>(cloud, "request", { id: approvalId }).then(setApproval)
      .catch((error: Error) => setMessage(error.message));
  }, [cloud, approvalId]);

  async function decide(decision: "allow" | "deny" | "revoke") {
    setBusy(true);
    setMessage("");
    try {
      setApproval(await noteRequest<NoteApproval>(cloud, decision === "revoke" ? "revoke" : "decide", {
        id: approvalId, decision,
      }));
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  return <main className="login-page"><section className="login-card">
    <h1>Note access request</h1>
    {approvalId ? (
      approval ? <>
        {approval.title != null && <p><strong>{approval.title || "Untitled note"}</strong></p>}
        {approval.mode && <p>{permission(approval.mode)} · {approval.noteId?.slice(0, 8)}</p>}
        {approval.accessMode && <p>{approval.accessMode === "hosted" ? "Hosted editing" : "Uses an unlocked JNotes device"}</p>}
        {approval.status === "pending" ? <>
          <p>Allow reading and editing this note in the originating chat.</p>
          <div className="auth-links">
            <button className="primary" disabled={busy} onClick={() => void decide("allow")}>Allow</button>
            <button disabled={busy} onClick={() => void decide("deny")}>Deny</button>
          </div>
        </> : <>
          <p role="status">{states[approval.status] || "This request is unavailable."}</p>
          {approval.status === "approved" && <>
            <p>Read + edit approved for this chat. Return to ChatGPT to continue.</p>
            <button disabled={busy} onClick={() => void decide("revoke")}>End access</button>
          </>}
        </>}
      </> : <p>Checking request…</p>
    ) : <p>This link does not identify a JNotes request.</p>}
    {message && <p role="alert">{message}</p>}
    <a href="/">Open JNotes</a>
  </section></main>;
}

export function ChatGptNoteSettings({ cloud, linked }: { cloud: Cloud; linked: boolean }) {
  const [status, setStatus] = useState<NoteSyncStatus>();
  const [history, setHistory] = useState<NoteHistory>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function load() {
    const current = await cloud.rpc<NoteSyncStatus>("chatgpt_note_sync_status");
    setStatus(current);
    if (current.grant) setHistory(await noteRequest<NoteHistory>(cloud, "history"));
    else setHistory(undefined);
  }
  useEffect(() => {
    void load().catch(() => setMessage("Could not check note access."));
  }, [cloud, linked]);

  async function update(action: "enable" | "disable" | "refresh" | "revoke" | "end_chat", id?: string) {
    setBusy(true);
    setMessage("");
    try {
      if (action === "enable") await enableNoteAccess(cloud);
      else if (action === "disable" || action === "revoke" || action === "end_chat") await noteRequest(cloud, action, { id });
      else {
        await cloud.refresh(false);
        await refreshChatGptNotes(cloud);
      }
      await load();
      setMessage({ enable: "Personal note access enabled.", disable: "Personal note access revoked.",
        refresh: "Checked for updated notes and requests.", revoke: "Note access revoked.", end_chat: "Access ended for that chat." }[action]);
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  if (!linked) return null;
  return <>
    <h3>Personal notes</h3>
    <p>Share Personal titles and allow new notes. Allow Read + edit once for each existing note a chat uses.</p>
    {status && <div className="auth-links">
      <button disabled={busy} onClick={() => void update(status.enabled ? "disable" : "enable")}>
        {status.enabled ? "Revoke note access" : "Enable note access"}
      </button>
      {status.enabled && <button disabled={busy} onClick={() => void update("refresh")}>Refresh notes and requests</button>}
    </div>}
    {message && <p role="status">{message}</p>}
    <HostedNoteSettings cloud={cloud} titleSharing={status?.enabled === true} />
    {history && (history.approvals?.length > 0 || history.actions?.length > 0) && <details>
      <summary>Note access history</summary>
      <ul>{history.approvals.map((item) => <li key={item.id}>
        <strong>{item.title || "Untitled note"}</strong> · {permission(item.mode)} · {states[item.state] || item.state} · {new Date(item.requestedAt).toLocaleString()}
        {item.state === "pending" && <> · <a href={"/chatgpt/note-access?id=" + item.id}>Review</a></>}
        {["approved", "pending"].includes(item.state) && <>
          {" · "}<button disabled={busy} onClick={() => void update("revoke", item.id)}>Revoke note access</button>
          {item.mode === "edit" && <button disabled={busy} onClick={() => void update("end_chat", item.id)}>End access for this chat</button>}
        </>}
      </li>)}</ul>
      <ul>{history.actions.map((item) => <li key={item.id}>
        {item.kind === "read" ? "Read" : item.kind === "create" ? "Create" : item.kind === "append" ? "Append" : "Edit"} · {states[item.state] || item.state} · {new Date(item.requestedAt).toLocaleString()}
        {cloud.entries.get(item.noteId)?.payload.title ? " · " + cloud.entries.get(item.noteId)!.payload.title : ""}
      </li>)}</ul>
    </details>}
  </>;
}
