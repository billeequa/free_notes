import { useEffect, useState } from "react";
import type { Cloud } from "./client";
import { enableNoteAccess, noteRequest, refreshChatGptNotes,
  type NoteApproval, type NoteHistory, type NoteSyncStatus } from "./chatgptNotes";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const permission = (mode: NoteApproval["mode"]) => mode === "append" ? "Read + write (append only)" : "Read only";
const states: Record<string, string> = {
  pending: "Awaiting approval", approved: "Approved", denied: "Denied", revoked: "Revoked",
  expired: "Expired", disabled: "Personal note access is disabled in Settings.", missing: "Request unavailable.",
  changed: "The note changed. Ask ChatGPT for a fresh request.", read: "Read", ready: "Ready to collect",
  applied: "Saved", queued: "Waiting for JNotes sync",
};

export function ChatGptNoteAccess({ cloud }: { cloud: Cloud }) {
  const [query] = useState(() => new URLSearchParams(window.location.search));
  const id = query.get("id");
  const pair = query.get("pair");
  const approvalId = id && !pair && uuid.test(id) ? id : null;
  const pairId = pair && !id && uuid.test(pair) ? pair : null;
  const [approval, setApproval] = useState<NoteApproval>();
  const [pairStatus, setPairStatus] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    if (approvalId) void noteRequest<NoteApproval>(cloud, "request", { id: approvalId }).then(setApproval)
      .catch((error: Error) => setMessage(error.message));
    if (pairId) void noteRequest<{ status: string }>(cloud, "pair_info", { id: pairId }).then((data) => setPairStatus(data.status))
      .catch((error: Error) => setMessage(error.message));
  }, [cloud, approvalId, pairId]);

  async function decide(decision: "once" | "hour" | "deny" | "revoke") {
    setBusy(true);
    setMessage("");
    try {
      setApproval(await noteRequest<NoteApproval>(cloud, decision === "revoke" ? "revoke" : "decide", {
        id: approvalId, decision,
      }));
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function confirmPair() {
    setBusy(true);
    setMessage("");
    try {
      const result = await noteRequest<{ status: string }>(cloud, "pair_confirm", { id: pairId, code: code.trim() });
      if (result.status === "wrong_code") setMessage("The code did not match the request. Check the code shown in ChatGPT.");
      else { setPairStatus(result.status); setCode(""); }
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }

  return <main className="login-page"><section className="login-card">
    <h1>{pairId ? "Pair ChatGPT for note approvals" : "Note access request"}</h1>
    {pairId ? (
      pairStatus === "pending" ? <form onSubmit={(event) => { event.preventDefault(); void confirmPair(); }}>
        <p>Enter the eight-character code shown in the JNotes card in ChatGPT. Pairing lets that browser send your approval clicks to JNotes.</p>
        <label htmlFor="jnotes-pair-code">Pairing code</label>
        <input id="jnotes-pair-code" value={code} onChange={(event) => setCode(event.target.value)}
          autoComplete="off" autoCapitalize="none" spellCheck={false} maxLength={8} />
        <button className="primary" disabled={busy || !/^[A-Za-z0-9_-]{8}$/.test(code.trim())}>Pair browser</button>
      </form> : <p>{pairStatus === "paired" ? "Paired. Return to ChatGPT and select Check pairing."
        : pairStatus ? states[pairStatus] || "This pairing request is unavailable." : "Checking pairing…"}</p>
    ) : approvalId ? (
      approval ? <>
        {approval.title != null && <p><strong>{approval.title || "Untitled note"}</strong></p>}
        {approval.mode && <p>{permission(approval.mode)}</p>}
        {approval.status === "pending" ? <>
          <p>{approval.mode === "append" ? "Allow one read and one append, or allow both for an hour. Existing text is preserved."
            : "Allow one read, or allow reads for an hour."}</p>
          <div className="auth-links">
            <button className="primary" disabled={busy} onClick={() => void decide("once")}>Allow once</button>
            <button disabled={busy} onClick={() => void decide("hour")}>Allow for 1 hour</button>
            <button disabled={busy} onClick={() => void decide("deny")}>Deny</button>
          </div>
        </> : <>
          <p role="status">{states[approval.status] || "This request is unavailable."}</p>
          {approval.status === "approved" && <>
            <p>Access ends at {new Date(approval.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Return to ChatGPT to continue.</p>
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

  async function update(action: "enable" | "disable" | "refresh" | "revoke", id?: string) {
    setBusy(true);
    setMessage("");
    try {
      if (action === "enable") await enableNoteAccess(cloud);
      else if (action === "disable" || action === "revoke") await noteRequest(cloud, action, { id });
      else {
        await cloud.refresh(false);
        await refreshChatGptNotes(cloud);
      }
      await load();
      setMessage({ enable: "Personal note access enabled.", disable: "Personal note access revoked.",
        refresh: "Checked for updated notes and requests.", revoke: "Request access revoked." }[action]);
    } catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  if (!linked) return null;
  return <>
    <h3>Personal notes</h3>
    <p>Share Personal titles and allow new notes. Existing notes require approval to read or append.</p>
    {status && <div className="auth-links">
      <button disabled={busy} onClick={() => void update(status.enabled ? "disable" : "enable")}>
        {status.enabled ? "Revoke note access" : "Enable note access"}
      </button>
      {status.enabled && <button disabled={busy} onClick={() => void update("refresh")}>Refresh notes and requests</button>}
    </div>}
    {message && <p role="status">{message}</p>}
    {history && (history.approvals?.length > 0 || history.actions?.length > 0) && <details>
      <summary>Note access history</summary>
      <ul>{history.approvals.map((item) => <li key={item.id}>
        <strong>{item.title || "Untitled note"}</strong> · {permission(item.mode)} · {states[item.state] || item.state} · {new Date(item.requestedAt).toLocaleString()}
        {item.state === "pending" && <> · <a href={"/chatgpt/note-access?id=" + item.id}>Review</a></>}
        {["approved", "pending"].includes(item.state) && <> · <button disabled={busy} onClick={() => void update("revoke", item.id)}>Revoke</button></>}
      </li>)}</ul>
      <ul>{history.actions.map((item) => <li key={item.id}>
        {item.kind === "read" ? "Read" : item.kind === "create" ? "Create" : "Append"} · {states[item.state] || item.state} · {new Date(item.requestedAt).toLocaleString()}
        {cloud.entries.get(item.noteId)?.payload.title ? " · " + cloud.entries.get(item.noteId)!.payload.title : ""}
      </li>)}</ul>
    </details>}
  </>;
}
