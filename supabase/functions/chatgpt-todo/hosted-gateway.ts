import { sealDirect, type DirectEnvelope } from "./direct-crypto.ts";
import { taskSnapshotContext } from "./direct-saves.ts";
import { importHostedRecipient, sealHosted, type HostedRecipient } from "./hosted-crypto.ts";
import { hostedPayload } from "./hosted-text.ts";
import { hostedUuid, signHostedRequest, type HostedRoute } from "./hosted-transport.ts";
import { newPayload } from "./record-payload.ts";

type Json = Record<string, unknown>;
type Sealed = { nonce: string; ciphertext: string };
type Scope = { owner: string; grant: string; epoch: string };
type Cursor = Scope & { cursor: number };
type Basis = Cursor & { status: string; title?: Sealed; noteId?: string; revision: number; taskSnapshot: Sealed | null };
type OwnerBasis = Basis & HostedRecipient & { keyId: string; deployment: string; publicKey: string; spki: string;
  noteSnapshot?: Sealed; futureNotes: boolean; settingsVersion: number; sharing: boolean; requestedAt: string; payload: Sealed; enabled: boolean };
type Indexed = { id: string; title: Sealed; revision: number; mode: string };
type IndexPage = Cursor & { status: string; entries: Indexed[]; partial: boolean; indexed: boolean };

export type HostedGatewayConfig = {
  origin: string;
  issuer: string;
  audience: string;
  keyId: string;
  signingKey: Promise<CryptoKey>;
  pins: ReadonlyMap<string, string>;
  fetcher?: (request: Request) => Promise<Response>;
};

const id = (value: unknown): value is string => typeof value === "string" && hostedUuid.test(value);
const integer = (value: unknown, minimum = 0) => typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
const record = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const unavailable = { status: "temporarily_unavailable" };
const titleContext = (s: Scope, noteId: string, revision: number) => ["hosted-note-title", 1, s.owner, s.grant, s.epoch, noteId, revision];
const validTitle = (value: unknown): value is string =>
  typeof value === "string" && [...value].length <= 500 && !/[\r\n\x00\uD800-\uDFFF]/u.test(value);

export function createHostedGateway(config: HostedGatewayConfig, services: {
  edge: (action: string, args: Json) => Promise<unknown>;
  owner: (action: string, args: Json) => Promise<unknown>;
  seal: (context: unknown[], data: unknown) => Promise<Sealed>;
  open: <T>(context: unknown[], data: Sealed) => Promise<T>;
}) {
  const { edge, owner, seal, open } = services;
  async function send(path: HostedRoute, data: Json) {
    try {
      const request = await signHostedRequest(config.origin, config, await config.signingKey, path, data);
      const response = config.fetcher ? await config.fetcher(request) :
        await fetch(request, { signal: AbortSignal.timeout(12000) });
      if (!response.ok) return unavailable;
      const value = await response.json();
      return record(value) && typeof value.status === "string" ? value : unavailable;
    } catch {
      return unavailable;
    }
  }
  async function projection(state: Basis, title: string | undefined, revision: number, noteId: string, task = false) {
    const taskSnapshot = !task && state.taskSnapshot ?
      await seal(taskSnapshotContext({ ...state, cursor: state.cursor + 1 }),
        await open(taskSnapshotContext(state), state.taskSnapshot)) : undefined;
    return { cursor: state.cursor, grant: state.grant, ...(taskSnapshot ? { taskSnapshot } : {}),
      ...(title === undefined ? {} : { title: await seal(titleContext(state, noteId, revision), { title }) }) };
  }
  async function publish(scope: Cursor, source: unknown) {
    if (!Array.isArray(source)) return;
    const entries = await Promise.all(source.map(async ({ id, revision, title }) =>
      ({ id, revision, title: await seal(titleContext(scope, id, revision), { title: [...title].slice(0, 500).join("") }) })));
    await edge("publish", { ...scope, entries });
  }
  return {
    publish,
    async titlePage(accessHash: string, after: unknown, offset: unknown) {
      if ((after !== undefined && !id(after)) || !integer(offset) || Number(offset) > 50000) return null;
      const state = await edge("titles", { accessHash, id: after, offset }) as IndexPage | null;
      if (state?.status !== "ok" || !state.indexed) return null;
      const notes = await Promise.all(state.entries.slice(0, 50).map(async (entry) => ({
        id: entry.id, mode: entry.mode,
        title: (await open<{ title: string }>(titleContext(state, entry.id, entry.revision), entry.title)).title,
      })));
      return { notes, partial: state.partial, next: state.entries.length === 51 ? notes[49].id : null, version: state.cursor };
    },
    async approval(accessHash: string, chat: string, noteId: string) {
      const fields = { accessHash, chat, noteId };
      const entry = await edge("lookup", fields) as (Scope & Indexed & { status: string }) | null;
      if (entry?.status !== "ok") return null;
      const { title } = await open<{ title: string }>(titleContext(entry, noteId, entry.revision), entry.title);
      const approvalId = crypto.randomUUID();
      return await edge("request", { ...fields, revision: entry.revision, id: approvalId,
        title: await seal(["note-approval", approvalId], { title }) }) as Json;
    },
    status(context: Json) { return send("/v1/note/status", context); },
    async run(kind: "read" | "edit", context: Json, args: Json) {
      const routing = await edge("route", { ...context, id: context.approvalId }) as Json;
      if (routing?.status === "device") return null;
      if (routing?.status !== "hosted") return routing ?? unavailable;
      if (kind === "read") return send("/v1/note/read", { ...context, revision: args.revision, offsetByte: args.offsetByte });
      const change = Object.fromEntries(Object.entries(args).filter(([key]) => !["approvalId", "requestId", "revision"].includes(key)));
      for (let attempt = 0; attempt < 3; attempt++) {
        const basis = await edge("basis", { ...context, id: context.approvalId }) as Basis;
        if (basis?.status !== "ready" || !basis.noteId || !basis.title) return { status: basis?.status ?? "revoked" };
        const title = args.title === undefined || !validTitle(args.title) ?
          (await open<{ title: string }>(titleContext(basis, basis.noteId, basis.revision), basis.title)).title : args.title;
        const result = await send("/v1/note/edit", { ...context, revision: args.revision, append: "text" in args, change,
          projection: { ...await projection(basis, title, basis.revision + 1, basis.noteId),
            noteId: basis.noteId, revision: basis.revision } });
        if (result.status !== "retry") return result;
      }
      return unavailable;
    },
    async ownerCommit(ownerId: string, ownerSession: string, args: Json) {
      const { noteId, epoch, keyId, op, device, mode, generation, base, floor, settingsVersion, envelope, wrapper, title, kind, deleted } = args;
      if (!id(noteId) || !id(epoch) || !id(keyId) || !id(op) || !id(device) || !integer(base) || !integer(floor) ||
        !integer(settingsVersion) || !record(envelope) || typeof deleted !== "boolean" ||
        !["standard", "other", "task"].includes(String(kind)) || !["private", "enable", "edit", "default", "retire"].includes(String(mode)) ||
        (generation != null && !id(generation)) || (wrapper != null && !record(wrapper)) ||
        (title !== undefined && !validTitle(title))) return { status: "invalid_input" };
      const auth = { owner: ownerId, ownerSession, noteId };
      for (let attempt = 0; attempt < 3; attempt++) {
        const basis = await owner("basis", auth) as OwnerBasis;
        if (basis?.status !== "ready") return unavailable;
        if (mode === "enable" && basis.noteSnapshot)
          await publish(basis, await open(["note-titles", basis.grant, basis.epoch, basis.cursor], basis.noteSnapshot));
        const publishedTitle = basis.sharing && validTitle(title) ? title : undefined;
        const result = await owner("commit", { ...auth, epoch, keyId, op, device, mode, generation, base, floor,
          settingsVersion, envelope, wrapper, kind, deleted,
          ...await projection(basis, publishedTitle, Number(base) + 1, noteId, kind === "task") }) as Json;
        if (result?.status !== "retry") return result;
      }
      return unavailable;
    },
    async create(accessHash: string, op: string, queued: Json) {
      if (queued.status !== "queued" || !id(queued.noteId)) return queued;
      const noteId = queued.noteId;
      const args = { accessHash, op, noteId };
      const first = await owner("create_basis", args) as OwnerBasis;
      if (first?.status !== "ready") return { ...queued, status: first?.status ?? "temporarily_unavailable" };
      if (!first.publicKey) return first.futureNotes ? { ...queued, ...unavailable } : null;
      const hosted = first.futureNotes;
      if (hosted && !first.enabled) return { ...queued, ...unavailable };
      const original = await open<{ title: string; body: string }>(["note-action", op], first.payload);
      const at = new Date(first.requestedAt).toISOString();
      const payload = hostedPayload({ ...newPayload("note", original.title), id: noteId, body: original.body,
        created_at: at, modified_at: at, order: Date.parse(at) }, noteId);
      const context = { deployment: first.deployment, owner: first.owner, keyId: first.keyId, id: noteId, revision: 1, deleted: false };
      const generation = hosted ? crypto.randomUUID() : null;
      let written: { envelope: DirectEnvelope; wrapper?: unknown };
      if (generation) {
        const recipient = await importHostedRecipient(first.spki, first, config.pins);
        written = await sealHosted(first.publicKey, { ...context, epoch: first.epoch, generation }, payload, recipient);
      } else written = { envelope: await sealDirect(first.publicKey, context, payload) };
      for (let attempt = 0; attempt < 3; attempt++) {
        const basis = attempt === 0 ? first : await owner("create_basis", args) as OwnerBasis;
        if (basis?.status !== "ready") return { ...queued, status: basis?.status ?? "temporarily_unavailable" };
        if (basis.epoch !== first.epoch || basis.keyId !== first.keyId || basis.settingsVersion !== first.settingsVersion)
          return { ...queued, status: "changed" };
        const commit = await owner("commit", { ...args, epoch: first.epoch, keyId: first.keyId, base: 0,
          kind: "standard", mode: hosted ? "default" : "private", generation, settingsVersion: first.settingsVersion,
          device: "00000000-0000-4000-8000-000000000001", ...written,
          ...await projection(basis, payload.title, 1, noteId) }) as Json;
        if (commit.status === "OK") return { ...queued, status: "applied", revision: commit.revision };
        if (commit.status === "request_id_reused") {
          const settled = await owner("create_basis", args) as OwnerBasis;
          return { ...queued, status: settled?.status === "applied" ? "applied" : "request_id_reused" };
        }
        if (commit.status !== "retry") return { ...queued, status: commit.status };
      }
      return { ...queued, ...unavailable };
    },
  };
}
export type HostedGateway = ReturnType<typeof createHostedGateway>;
