import { encodeDirectBytes, importDirectPrivateKey, openDirect, type RecordContext } from "../supabase/functions/chatgpt-todo/direct-crypto";
import { decodeJSON, expand, open } from "./crypto";
import { recordAAD, validatePayload, type Payload, type Remote } from "./types";

export async function decodeRecord(key: Uint8Array, identity: Pick<RecordContext, "deployment" | "owner" | "keyId">, record: Remote) {
  const context = { ...identity, id: record.id, revision: record.revision, deleted: record.deleted };
  const openLegacy = async (legacy: { id: string; revision: number; deleted: boolean; envelope: Extract<Remote["envelope"], { protocol_version: 1 }> }) =>
    decodeJSON<Payload>(await open(key, legacy.envelope, recordAAD(identity.deployment, identity.owner, identity.keyId,
      legacy.id, legacy.revision, legacy.deleted)));
  const envelope = record.envelope;
  if (envelope.protocol_version === 1) return validatePayload(await openLegacy({ ...record, envelope }), record.id);
  if (envelope.protocol_version !== 2 || identity.deployment.endsWith("/work")) throw Error("Unsupported JNotes record");

  const seed = expand(key, "chatgpt-write/x25519");
  const privateKey = await importDirectPrivateKey(seed).finally(() => seed.fill(0));
  const plain = await openDirect(privateKey, context, envelope);
  const source = envelope.source;
  if (!source) return validatePayload(plain as Payload, record.id);
  const patch = plain as { createdAt?: string; completedAt?: string };
  const base = source.envelope.protocol_version === 1
    ? await openLegacy({ ...source, envelope: source.envelope })
    : await openDirect(privateKey, { ...identity, id: source.id, revision: source.revision, deleted: source.deleted }, source.envelope) as Payload;
  validatePayload(base, source.id);
  if (base.kind !== "task" || source.deleted || (source.id !== record.id && !patch.createdAt) ||
      (patch.createdAt !== undefined && typeof patch.createdAt !== "string") ||
      (patch.completedAt !== undefined && typeof patch.completedAt !== "string")) throw Error("Invalid JNotes task change");
  const payload = { ...base, id: record.id, completed_at: patch.completedAt ?? null };
  if (patch.createdAt) {
    payload.created_at = payload.modified_at = patch.createdAt;
    payload.order = Date.parse(patch.createdAt);
  }
  if (patch.completedAt) payload.modified_at = patch.completedAt;
  return validatePayload(payload, record.id);
}

export async function directPublicKey(vaultKey: Uint8Array) {
  const seed = expand(vaultKey, "chatgpt-write/x25519");
  const privateKey = await importDirectPrivateKey(seed).finally(() => seed.fill(0));
  const base = Uint8Array.of(9, ...new Uint8Array(31));
  const publicBase = await crypto.subtle.importKey("raw", base, "X25519", false, []);
  const bytes = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: publicBase }, privateKey, 256));
  return encodeDirectBytes(bytes);
}
