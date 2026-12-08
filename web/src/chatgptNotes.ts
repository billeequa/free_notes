import type { Cloud, Entry } from "./client";
import { chatGptAvailable, sendChatGpt } from "./chatgptTodo";
import { jsonBytes, seal } from "../../protocol/crypto";
import { newPayload, recordAAD, type Payload } from "../../protocol/types";

export type NoteSyncStatus = {
  grant?: string;
  enabled: boolean;
  cursor?: number;
  highWater?: number;
  pending: boolean;
};
export type NoteApproval = {
  id: string;
  noteId: string;
  title: string;
  mode: "read" | "append" | "edit";
  accessMode?: "hosted" | "device";
  duration: "once" | "hour" | "chat" | null;
  status: string;
  expiresAt: string;
};
export type NoteHistory = {
  approvals: (Omit<NoteApproval, "status"> & { state: string; requestedAt: string })[];
  actions: { id: string; noteId: string; kind: "read" | "create" | "append" | "edit"; state: string; requestedAt: string }[];
};
type NoteJob = {
  id: string;
  noteId: string;
  kind: "read" | "create" | "append" | "edit";
  grant: string;
  epoch: string;
  revision: number;
  requestedAt: string;
  title?: string;
  body?: string;
};

export function noteRequest<T>(cloud: Cloud, action: string, args: object = {}) {
  return sendChatGpt<T>(cloud, "notes", { action, ...args });
}

function isPersonalNote(payload: Payload) {
  return payload.kind === "note" && payload.subtype === "standard" && payload.journal_date === null;
}

export function projectNotes(entries: Iterable<Entry>) {
  return [...entries]
    .filter(({ remote, payload }) => !remote.deleted && isPersonalNote(payload))
    .sort((a, b) => b.payload.modified_at.localeCompare(a.payload.modified_at) || a.payload.id.localeCompare(b.payload.id))
    .map(({ payload, remote }) => ({ id: payload.id, title: payload.title, revision: remote.revision }));
}

function publish(cloud: Cloud, status: NoteSyncStatus, action: "enable" | "publish") {
  const notes = projectNotes(cloud.entries.values());
  return noteRequest<{ status: string }>(cloud, action, {
    grant: status.grant, cursor: cloud.cursor, epoch: cloud.vault.epoch, notes,
  });
}

export async function enableNoteAccess(cloud: Cloud) {
  await cloud.refresh(false);
  const status = await cloud.rpc<NoteSyncStatus>("chatgpt_note_sync_status");
  if (!status.grant || cloud.cursor !== status.highWater || (await publish(cloud, status, "enable")).status !== "published")
    throw Error("JNotes changed during setup. Try enabling note access again.");
}

export function appendNoteText(body: string, text: string) {
  const separator = !body || text.startsWith("\n") ? "" : body.endsWith("\n\n") ? "" : body.endsWith("\n") ? "\n" : "\n\n";
  return body + separator + text;
}

async function applyNoteJob(cloud: Cloud, job: NoteJob) {
  if (job.epoch !== cloud.vault.epoch || cloud.key.length !== 32) return false;
  const entry = cloud.entries.get(job.noteId);
  const note = entry && !entry.remote.deleted && isPersonalNote(entry.payload) && entry.remote.revision === job.revision
    ? entry.payload : null;
  if (job.kind === "read") {
    const fields = { id: job.id, epoch: job.epoch, cursor: cloud.cursor };
    await noteRequest(cloud, "read_ready", note
      ? { ...fields, revision: job.revision, title: note.title, body: note.body }
      : { ...fields, valid: false });
    return false;
  }

  let payload: Payload | null = null;
  const now = new Date().toISOString();
  if (job.kind === "create" && !entry && typeof job.title === "string" && typeof job.body === "string") {
    const at = new Date(job.requestedAt).toISOString();
    payload = { ...newPayload("note", job.title), id: job.noteId, body: job.body, created_at: at, modified_at: at, order: Date.parse(at) };
  } else if (job.kind === "append" && note && typeof job.body === "string") {
    payload = { ...note, body: appendNoteText(note.body, job.body), modified_at: now };
  } else if (job.kind === "edit" && note && (typeof job.body === "string" || typeof job.title === "string")) {
    payload = { ...note, title: job.title ?? note.title, body: job.body ?? note.body, modified_at: now };
  }
  // SQL checks the job, live grant and record revision again before committing.
  const envelope = payload ? await seal(cloud.key, cloud.vault.key_id, jsonBytes(payload),
    recordAAD(cloud.bootstrap.deployment_id, cloud.owner, cloud.vault.key_id, job.noteId, job.revision + 1, false)) : null;
  if (cloud.key.length !== 32) return false;
  const result = await cloud.rpc<{ status: string }>("chatgpt_apply_note_write", {
    p_job: job.id, p_epoch: job.epoch, p_cursor: cloud.cursor, p_device: cloud.device, p_envelope: envelope,
  });
  return result.status === "applied";
}

const refreshing = new WeakSet<Cloud>();

export async function refreshChatGptNotes(cloud: Cloud) {
  if (!chatGptAvailable(cloud) || !cloud.vault || cloud.key.length !== 32 || refreshing.has(cloud)) return;
  refreshing.add(cloud);
  try {
    let status = await cloud.rpc<NoteSyncStatus>("chatgpt_note_sync_status");
    if (!status.enabled || cloud.cursor !== status.highWater) return;
    if (status.pending && !cloud.pending.size && !cloud.conflicts.size) {
      const { job } = await noteRequest<{ job?: NoteJob }>(cloud, "pending", { grant: status.grant, edit: true });
      if (job && job.grant === status.grant && await applyNoteJob(cloud, job)) {
        await cloud.refresh(false);
        status = await cloud.rpc<NoteSyncStatus>("chatgpt_note_sync_status");
      }
    }
    if (status.enabled && status.cursor !== status.highWater && cloud.cursor === status.highWater &&
        [...cloud.entries.values()].every(({ remote }) => remote.seq <= cloud.cursor)) {
      await publish(cloud, status, "publish");
    }
  } finally {
    refreshing.delete(cloud);
  }
}
