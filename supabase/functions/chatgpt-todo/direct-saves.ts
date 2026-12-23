import { sealDirect, type RecordContext, type Source } from "./direct-crypto.ts";

type Json = Record<string, unknown>;
type Snapshot = { nonce: string; ciphertext: string };
type Cursor = { grant: string; epoch: string; cursor: number };
type ActionKind = "create" | "complete" | "trash" | "note";
type Plan = Cursor & Omit<RecordContext, "id" | "revision" | "deleted"> & {
  id: string; kind: ActionKind; target: string; basis: number; requestedAt: string; nextTask: string | null;
  source: Source | null; publicKey: string; payload: Snapshot;
  taskCursor: number; taskBasis: Snapshot | null; taskSnapshot: Snapshot | null; noteSnapshot: Snapshot | null;
};
type Task = { id: string; revision: number; title: string; flags: string[]; repeating: boolean; createdAt: string; lastCompletedAt: string | null };
type Note = { id: string; title: string; revision: number };
type Transport = {
  operate: (action: string, args: Json) => Promise<unknown>;
  seal: (context: unknown[], data: unknown) => Promise<Snapshot>;
  open: <T>(context: unknown[], payload: Snapshot) => Promise<T>;
};

export const taskSnapshotContext = (s: Cursor) => [s.grant, s.epoch, s.cursor];
export const noteSnapshotContext = (s: Cursor) => ["note-titles", s.grant, s.epoch, s.cursor];

function newPayload(id: string, kind: "task" | "note", title: string, body: string, at: string) {
  return { id, kind, title, body, description: "", created_at: at, modified_at: at,
    subtype: "standard", journal_date: null, double_x_date: null, template_version: 0,
    completed_at: null, flagged: false, flags: [], order: kind === "task" ? Date.parse(at) : 0 };
}

export function directSaves({ operate, seal, open }: Transport) {
  async function commit(plan: Plan, request: Json): Promise<Json | null> {
    const { id, kind, target, basis, source, epoch, grant, cursor, publicKey } = plan;
    const at = new Date(plan.requestedAt).toISOString();
    const context = { deployment: plan.deployment, owner: plan.owner, keyId: plan.keyId, id: target, revision: basis + 1, deleted: kind === "trash" };
    let tasks = plan.taskSnapshot ? await open<Task[]>(taskSnapshotContext(plan), plan.taskSnapshot) : null;
    let notes = plan.noteSnapshot ? await open<Note[]>(noteSnapshotContext(plan), plan.noteSnapshot) : null;
    const changes = [];

    if (kind === "create") {
      const { title, description } = await open<{ title: string; description?: string }>(["action", grant, epoch, id], plan.payload);
      changes.push(await sealDirect(publicKey, context, {...newPayload(target, "task", title, "", at),description:description??""}));
      if (tasks) tasks = [...tasks, { id: target, title, revision: 1, flags: [], repeating: false, createdAt: at, lastCompletedAt: null }];
    } else if (kind === "note") {
      const { title, body } = await open<{ title: string; body: string }>(["note-action", id], plan.payload);
      changes.push(await sealDirect(publicKey, context, newPayload(target, "note", title, body, at)));
      if (notes) notes = [{ id: target, title, revision: 1 }, ...notes];
    } else {
      const taskBasis = tasks ?? (plan.taskBasis && await open<Task[]>(taskSnapshotContext({ ...plan, cursor: plan.taskCursor }), plan.taskBasis));
      const task = taskBasis?.find((item) => item.id === target && item.revision === basis);
      if (!task || !source) return { status: "queued" };
      changes.push(await sealDirect(publicKey, context, {
        ...(source.id !== target && { createdAt: task.createdAt }),
        ...(kind === "complete" && { completedAt: at }),
      }, source));
      if (tasks) tasks = tasks.filter((item) => item.id !== target);
      if (kind === "complete" && task.repeating && plan.nextTask) {
        const successor = plan.nextTask;
        changes.push(await sealDirect(publicKey, { ...context, id: successor, revision: 1 }, { createdAt: at }, source));
        if (tasks) tasks.push({ ...task, id: successor, revision: 1, createdAt: at, lastCompletedAt: at });
      }
    }

    const published = { grant, epoch, cursor: cursor + changes.length };
    const [taskSnapshot, noteSnapshot] = await Promise.all([
      tasks && seal(taskSnapshotContext(published), tasks),
      notes && seal(noteSnapshotContext(published), notes),
    ]);
    return await operate("commit", { ...request, id, grant, epoch, cursor, publicKey, changes,
      ...(taskSnapshot && { taskSnapshot }), ...(noteSnapshot && { noteSnapshot }) }) as Json | null;
  }

  async function save(request: Json): Promise<Json | null> {
    for (let attempt = 0; attempt < 4; attempt++) {
      const prepared = await operate("prepare", request) as (Json & Partial<Plan>) | null;
      if (prepared?.status !== "ready") return prepared;
      const result = await commit(prepared as Plan, request);
      if (result?.status !== "retry") return result;
    }
    return { status: "queued" };
  }

  return {
    completed(accessHash: string, target: string) {
      return operate("completed", { accessHash, category: "task", target }) as Promise<Json | null>;
    },
    async job(accessHash: string, category: "task" | "note", id: string, queued: Json) {
      if (queued.status !== "queued") return queued;
      const result = await save({ accessHash, category, id });
      return result && ["applied", "skipped", "changed", "revoked", "expired", "quota"].includes(String(result.status))
        ? { ...queued, ...result } : queued;
    },
    async trash(accessHash: string, chat: string, batchId: string) {
      for (let remaining = 20; remaining > 0; remaining--) {
        const result = await save({ accessHash, chat, category: "trash", batchId });
        if (result?.status !== "applied" && result?.status !== "skipped") break;
      }
    },
  };
}
