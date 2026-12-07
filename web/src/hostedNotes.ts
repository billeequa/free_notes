import type { Cloud, Entry } from "./client";
import { chatGptAvailable } from "./chatgptTodo";
import { noteRequest } from "./chatgptNotes";
import { directPublicKey } from "../../protocol/direct";
import { jsonBytes, seal } from "../../protocol/crypto";
import { recordAAD, type Payload, type Remote } from "../../protocol/types";
import { importHostedRecipient, sealHosted, type HostedWrapper } from "../../supabase/functions/chatgpt-todo/hosted-crypto";
import { hostedPayload } from "../../supabase/functions/chatgpt-todo/hosted-text";
import pins from "../../config/hosted-recipients.json";

export type HostingState = {
  enabled: boolean; epoch: string; keyId: string; keyVersion: string; fingerprint: string; spki: string;
  futureNotes: boolean; settingsVersion: number; generation: string | null; revision: number | null;
};
export type HostingEntry = { id: string; revision: number; generation: string };
export type HostedWrite = {
  noteId: string; epoch: string; keyId: string; op: string; device: string; base: number; floor: number;
  settingsVersion: number; mode: "private" | "enable" | "edit" | "default" | "retire"; generation: string | null;
  kind: "task" | "standard" | "other"; deleted: boolean; envelope: Remote["envelope"]; wrapper?: HostedWrapper;
};
export type HostedResult = { status: string; revision: number; seq: number; current: Remote | null };

const pinSet = new Map<string, string>(Object.entries(pins));

export function isHostedNote(payload: Payload) {
  return payload.kind === "note" && payload.subtype === "standard" && payload.journal_date === null && payload.double_x_date === null;
}

export async function hostingState(cloud: Cloud, note?: string): Promise<HostingState | null> {
  if (typeof window === "undefined" || !chatGptAvailable(cloud)) return null;
  const { data, error } = await cloud.api.rpc("hosted_note_capabilities", note ? { p_note: note } : {});
  if (error?.code === "PGRST202") return null; // Older backends keep their original save path.
  if (error) throw Error("Could not check hosted editing settings. Your draft is still open.");
  return data as HostingState;
}

export function canEnroll(status: HostingState | null) {
  return !!status?.enabled && pinSet.get(status.keyVersion) === status.fingerprint;
}

export async function hostedList(cloud: Cloud) {
  const notes: HostingEntry[] = [];
  for (;;) {
    const after = notes.at(-1)?.id;
    const page = await cloud.rpc<HostingEntry[]>("hosted_note_owner_list", after ? { p_after: after } : {});
    notes.push(...page);
    if (page.length < 100) return notes;
  }
}

export async function prepareHostedWrite(cloud: Cloud, payload: Payload, base: number, deleted: boolean,
  state: HostingState, op: string, action?: "enable" | "retire" | "copy"): Promise<HostedWrite> {
  if (state.epoch !== cloud.vault.epoch || state.keyId !== cloud.vault.key_id) throw Error("Cloud vault changed. Your draft is still open.");
  const eligible = isHostedNote(payload) && !deleted;
  const mode = action === "enable" ? "enable" : state.generation ? (eligible && action !== "retire" ? "edit" : "retire") :
    base === 0 && eligible && state.futureNotes && action !== "copy" ? "default" : "private";
  const kind = payload.kind === "task" ? "task" : eligible && action !== "copy" ? "standard" : "other";
  const generation = mode === "enable" || mode === "default" ? crypto.randomUUID() : state.generation;
  const { epoch, keyId, settingsVersion } = state;
  const context = { deployment: cloud.bootstrap.deployment_id, owner: cloud.owner, keyId, id: payload.id,
    revision: base + 1, deleted };
  const common = { noteId: payload.id, epoch, keyId, op, device: cloud.device, base, floor: cloud.cursor,
    settingsVersion, mode, generation, kind, deleted } satisfies Omit<HostedWrite, "envelope" | "wrapper">;
  if (generation && (mode === "enable" || mode === "default" || mode === "edit")) {
    const recipient = await importHostedRecipient(state.spki, state, pinSet);
    return { ...common, ...await sealHosted(await directPublicKey(cloud.key),
      { ...context, epoch, generation }, hostedPayload(payload, payload.id), recipient) };
  }
  return { ...common, envelope: await seal(cloud.key, keyId, jsonBytes(payload),
    recordAAD(context.deployment, context.owner, keyId, payload.id, base + 1, deleted)) };
}

export function sendHostedWrite(cloud: Cloud, prepared: HostedWrite, payload: Payload) {
  return noteRequest<HostedResult>(cloud, "hosted_commit", { ...prepared,
    ...(!prepared.deleted && isHostedNote(payload) && [...payload.title].length <= 500
      ? { title: payload.title } : {}) });
}

export async function registerHostedVault(cloud: Cloud, status: HostingState) {
  await cloud.rpc("chatgpt_enable_direct_saves", { p_epoch: status.epoch, p_key_id: status.keyId,
    p_public_key: await directPublicKey(cloud.key) });
}

export async function enrollHosted(cloud: Cloud, entry: Entry) {
  const { payload, remote } = entry;
  if (remote.deleted || !isHostedNote(payload) || cloud.pending.has(remote.id) || cloud.conflicts.has(remote.id))
    throw Error("Finish saving or resolving this note before enabling hosted editing.");
  const storage = ["jnotes-hosted-enrollment", cloud.owner, cloud.vault.epoch, remote.id].join("/");
  let pending: HostedWrite | undefined = JSON.parse(localStorage.getItem(storage) ?? "null") ?? undefined;
  if (pending) {
    const receipt = await cloud.rpc<{ status: string }>("hosted_note_owner_receipt",
      { p_epoch: pending.epoch, p_op: pending.op, p_note: pending.noteId, p_base: pending.base });
    if (receipt.status === "OK") {
      localStorage.removeItem(storage);
      return;
    }
    if (receipt.status !== "missing" || pending.base !== remote.revision) {
      localStorage.removeItem(storage);
      throw Error("The note changed. Review it before enabling hosted editing again.");
    }
  }
  const state = await hostingState(cloud, remote.id);
  if (!canEnroll(state) || !state) throw Error("Hosted editing is unavailable for this release.");
  if (state.generation) {
    localStorage.removeItem(storage);
    return;
  }
  if (state.settingsVersion !== pending?.settingsVersion) pending = undefined;
  await registerHostedVault(cloud, state);
  pending ??= await prepareHostedWrite(cloud, payload, remote.revision, false, state, crypto.randomUUID(), "enable");
  // The persisted operation contains ciphertext and identifiers only.
  localStorage.setItem(storage, JSON.stringify(pending));
  const saved = await sendHostedWrite(cloud, pending, payload);
  if (saved.status === "OK") localStorage.removeItem(storage);
  else if (["changed", "CONFLICT", "request_id_reused"].includes(saved.status)) {
    localStorage.removeItem(storage);
    throw Error("The note changed. Review it before enabling hosted editing again.");
  } else throw Error(saved.status === "quota" ? "Cloud storage is full." : "Could not enable this note. Retry to resume.");
}
