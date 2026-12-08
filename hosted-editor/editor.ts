import { encodeDirectBytes, type DirectEnvelope } from "../supabase/functions/chatgpt-todo/direct-crypto.ts";
import {
  importHostedRecipient, openHosted, sealHosted, type HostedContext, type HostedRecipient,
  type HostedUnwrap, type HostedWrapper,
} from "../supabase/functions/chatgpt-todo/hosted-crypto.ts";
import {
  applyHostedChange, hostedChunk, HostedInputError, hostedPayload, parseHostedChange,
} from "../supabase/functions/chatgpt-todo/hosted-text.ts";
import { HostedTransportError, hostedUuid, verifyHostedRequest } from "../supabase/functions/chatgpt-todo/hosted-transport.ts";

type Json = Record<string, unknown>;
type Ready = {
  status: "ready"; context: HostedContext; envelope: DirectEnvelope; wrapper: HostedWrapper;
  publicKey: string; nextRecipient: HostedRecipient & { spki: string }; grant: string; cursor: number;
};
export type HostedEditorDependencies = {
  sql: (action: string, args: Json) => Promise<Json>;
  takeNonce: (id: string, expiry: Date) => Promise<boolean>;
  transport: { issuer: string; audience: string; keyId: string; publicKey: CryptoKey };
  fingerprintKey: CryptoKey;
  unwrap: HostedUnwrap;
  recipientPins: ReadonlyMap<string, string>;
};

const text = new TextEncoder();
const validId = (value: unknown): value is string => typeof value === "string" && hostedUuid.test(value);
const validOffset = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2_100_000;
const validRevision = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const hidden = { status: "temporarily_unavailable" };
const invalid = { status: "invalid_input" };
const reply = (value: Json, status = 200) => Response.json(value, { status, headers: { "cache-control": "no-store" } });

export function createHostedEditor({ sql, takeNonce, transport, fingerprintKey, unwrap, recipientPins }: HostedEditorDependencies) {
  const versions = new Set(recipientPins.keys());
  return async (request: Request) => {
    try {
      const { path, value } = await verifyHostedRequest(request, transport, transport.publicKey, takeNonce);
      const { accessHash, chat, approvalId, requestId, revision, change, projection } = value;
      if (typeof accessHash !== "string" || accessHash.length > 100 || typeof chat !== "string" || chat.length > 150 ||
          !validId(requestId) || (approvalId !== undefined && !validId(approvalId))) return reply(invalid);
      const context = { accessHash, chat, approvalId, requestId };
      if (path === "/v1/note/status") return reply(await sql("status", context));
      if (!validId(approvalId)) return reply(invalid);
      const read = path === "/v1/note/read";
      const start = value.offsetByte ?? 0;
      const append = value.append === true;
      if (!validOffset(start) || (read && ((start > 0 || revision !== undefined) && !validRevision(revision))) ||
          (!read && (!validRevision(revision) || !object(change) || !object(projection)))) return reply(invalid);
      const edit = !read ? parseHostedChange(change as Json, append) : undefined;
      const range = edit?.replaceRange;
      const fingerprint = edit ? encodeDirectBytes(new Uint8Array(await crypto.subtle.sign("HMAC", fingerprintKey,
        text.encode(JSON.stringify(["jnotes.hosted.edit", 1, chat, approvalId, revision, append, edit.title ?? null,
          edit.body ?? null, edit.text ?? null, range ? [range.startByte, range.endByte, range.text] : null]))))) : undefined;
      const args = { ...context, revision, kind: read ? "read" : "edit", start, fingerprint };
      const result = await sql("prepare", args);
      if (result.status !== "ready") return reply(result);
      const data = result as unknown as Ready;
      const current = data.context;
      const payload = hostedPayload(await openHosted(current, data.envelope, data.wrapper, versions, unwrap), current.id);
      const final = { ...args, revision: current.revision, generation: current.generation, digest: data.wrapper.envelopeDigest };
      if (read) {
        const part = hostedChunk(payload.body, start);
        const auth = await sql("finish_read", { ...final, end: part.end, totalBytes: part.totalBytes });
        if (auth.status !== "authorized") return reply(auth);
        return reply({ status: "ready", noteId: current.id, title: payload.title, body: part.body, revision: current.revision,
          complete: part.complete, totalBytes: part.totalBytes, ...(part.complete ? {} : { nextOffsetByte: part.end }) });
      }
      const prepared = projection as Json;
      if (prepared.cursor !== data.cursor || prepared.grant !== data.grant) return reply({ status: "retry" });
      if (prepared.revision !== current.revision || prepared.noteId !== current.id || !object(prepared.title))
        return reply({ status: "changed", revision: current.revision });
      const changed = applyHostedChange(payload, edit!, new Date().toISOString().replace(/\.\d+Z$/, "Z"));
      const { spki, ...descriptor } = data.nextRecipient;
      const recipient = await importHostedRecipient(spki, descriptor, recipientPins);
      const next = await sealHosted(data.publicKey, { ...current, revision: current.revision + 1 }, changed.payload, recipient);
      return reply(await sql("commit", { ...final, start: changed.start, end: changed.end, totalBytes: changed.totalBytes,
        evidence: changed.evidence, ...next, cursor: data.cursor, grant: data.grant, title: prepared.title,
        ...(prepared.taskSnapshot ? { taskSnapshot: prepared.taskSnapshot } : {}) }));
    } catch (error) {
      if (error instanceof HostedTransportError) return reply({ status: "rejected" }, error.status);
      if (error instanceof HostedInputError) return reply({ status: error.status });
      return reply(hidden, 503);
    }
  };
}
