import { useEffect, useState } from "react";
import type { Cloud } from "./client";
import { canEnroll, enrollHosted, hostedList, hostingState, isHostedNote, registerHostedVault, type HostingEntry, type HostingState } from "./hostedNotes";

export function HostedNoteSettings({ cloud, titleSharing }: { cloud: Cloud; titleSharing: boolean }) {
  const [state, setState] = useState<HostingState | null>(null);
  const [enabled, setEnabled] = useState<HostingEntry[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [progress, setProgress] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function load() {
    const next = await hostingState(cloud);
    setState(next);
    if (next) setEnabled(await hostedList(cloud));
  }
  useEffect(() => { void load().catch(() => setMessage("Could not check hosted editing.")); }, [cloud, titleSharing]);
  if (!state || (!state.enabled && !enabled.length && !state.futureNotes)) return null;
  const enabledIds = new Set(enabled.map(({ id }) => id));
  const candidates = [...cloud.entries.values()].filter(({ remote, payload }) =>
    !enabledIds.has(remote.id) && !remote.deleted && isHostedNote(payload) &&
    !cloud.pending.has(remote.id) && !cloud.conflicts.has(remote.id))
    .sort((a, b) => a.payload.title.localeCompare(b.payload.title) || a.remote.id.localeCompare(b.remote.id));
  const label = (id: string) => cloud.entries.get(id)?.payload.title || "Note " + id.slice(0, 8);
  async function update(work: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await work(); await load(); }
    catch (error) { setMessage((error as Error).message); }
    finally { setBusy(false); }
  }
  async function enrollSelected() {
    for (const id of selected) {
      const entry = cloud.entries.get(id);
      if (!entry) continue;
      try {
        await enrollHosted(cloud, entry);
        setProgress((previous) => ({ ...previous, [id]: "Enabled" }));
        setSelected((previous) => previous.filter((item) => item !== id));
      } catch (error) {
        setProgress((previous) => ({ ...previous, [id]: (error as Error).message }));
      }
    }
    await cloud.refresh(false);
  }
  const enrollmentAllowed = canEnroll(state) && titleSharing;
  return <section>
    <h4>Hosted editing</h4>
    <p>The hosted editor can decrypt enabled notes. A chat you approve can read and edit the full note while your devices are offline.</p>
    {enabled.length > 0 && <ul>{enabled.map(({ id, generation }) => <li key={id}>{label(id)}{" "}
      <button disabled={busy} onClick={() => void update(async () => {
        const reply = await cloud.rpc<{ status: string }>("hosted_note_disable", { p_note: id, p_generation: generation });
        if (reply.status !== "private") throw Error("The note changed. Try again.");
      })}>Disable</button></li>)}</ul>}
    {(enabled.length > 0 || state.futureNotes) && <button disabled={busy}
      onClick={() => void update(() => cloud.rpc("hosted_note_disable_all"))}>Disable all hosted editing</button>}
    <label><input type="checkbox" checked={state.futureNotes} disabled={busy || (!state.futureNotes && !enrollmentAllowed)}
      onChange={(event) => {
        const value = event.target.checked;
        void update(async () => {
          if (value) await registerHostedVault(cloud, state);
          const result = await cloud.rpc<{ status: string }>("hosted_note_set_default", { p_epoch: state.epoch,
            p_version: state.settingsVersion, p_value: value });
          if (result.status !== "saved") throw Error("The setting changed or hosted editing is unavailable. Refresh and try again.");
        });
      }} /> Enable hosted editing for future Personal notes on their first successful cloud save</label>
    {enrollmentAllowed && <details>
      <summary>Choose existing notes</summary>
      <ul>{candidates.map(({ remote }) => <li key={remote.id}><label>
        <input type="checkbox" disabled={busy} checked={selected.includes(remote.id)} onChange={(event) =>
          setSelected((previous) => event.target.checked ? [...previous, remote.id] : previous.filter((id) => id !== remote.id))} />
        {label(remote.id)} · {remote.id.slice(0, 8)}
      </label></li>)}</ul>
      <button disabled={busy || !selected.length} onClick={() => void update(enrollSelected)}>Enable selected notes</button>
    </details>}
    {!!Object.keys(progress).length && <ul>{Object.entries(progress).map(([id, result]) =>
      <li key={id}>{label(id)} · {result}</li>)}</ul>}
    {message && <p role="status">{message}</p>}
  </section>;
}
