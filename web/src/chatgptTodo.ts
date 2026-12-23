import type { Cloud, Entry } from "./client";
import { projectNotes } from "./chatgptNotes";
import { completeRepeatingTask, nextRepeatId } from "../../protocol/repeat";
import { newPayload, recordAAD, type Payload } from "../../protocol/types";
import { jsonBytes, seal } from "../../protocol/crypto";

const origin = import.meta.env?.VITE_JNOTES_CHATGPT_ORIGIN ?? "https://j4notes.pages.dev";
const cloudOrigin = import.meta.env?.VITE_JNOTES_CHATGPT_SUPABASE ?? "https://aqamrwetutembtrxrfso.supabase.co";
const callback = "https://chatgpt.com/connector_platform_oauth_redirect";

export type ChatGptStatus = { grant: string | null; linked: boolean; cursor: number | null; highWater: number; canWrite: boolean; projectionVersion: number; hasPending: boolean; directSaves?: boolean };

export function chatGptAvailable(cloud: Cloud) {
  return cloud.workspace === "personal" && window.location.origin === origin &&
    new URL(cloud.config.supabase_url).origin === cloudOrigin;
}

export function chatGptAuthorization(params: URLSearchParams) {
  for (const key of params.keys()) if (params.getAll(key).length !== 1) return null;
  const request = Object.fromEntries(params);
  const scopes = request.scope?.split(" ");
  if (request.client_id !== "https://chatgpt.com/oauth/client.json" || request.redirect_uri !== callback ||
      request.resource !== origin + "/mcp" || request.response_type !== "code" ||
      (scopes && (!scopes.includes("tasks:read") || scopes.some(scope => scope !== "tasks:read" && scope !== "tasks:write"))) || request.code_challenge_method !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(request.code_challenge ?? "") || !request.state || request.state.length > 2048)
    return null;
  return request;
}

export function chatGptDenial(request: Record<string, string>) {
  const url = new URL(callback);
  url.search = new URLSearchParams({ error: "access_denied", state: request.state, iss: origin }).toString();
  return url.href;
}

export function chatGptRequestsWrite(request: Record<string, string>) {
  return request.scope?.split(" ").includes("tasks:write") ?? false;
}

export function projectTasks(entries: Iterable<Entry>, cursor: number) {
  const committed = [...entries].filter(({ payload, remote }) => remote.seq <= cursor && payload.kind === "task");
  const lastCompleted = new Map(committed.flatMap(({ payload }) =>
    payload.completed_at ? [[nextRepeatId(payload.id), payload.completed_at] as const] : []));
  return committed
    .filter(({ payload, remote }) => !remote.deleted && !payload.completed_at)
    .sort((a, b) => a.payload.order - b.payload.order || a.payload.id.localeCompare(b.payload.id))
    .map(({ payload, remote }) => ({
      id: payload.id,
      revision: remote.revision,
      title: payload.title,
      flags: payload.flagged && !payload.flags.length ? ["legacy"] : payload.flags,
      repeating: payload.repeat_on_complete === true,
      createdAt: payload.created_at,
      lastCompletedAt: payload.repeat_on_complete
        ? lastCompleted.get(payload.id) ?? (payload.id[14] === "8" ? payload.created_at : null)
        : null,
    }));
}

export async function sendChatGpt<T>(cloud: Cloud, endpoint: string, body: object): Promise<T> {
  if (!chatGptAvailable(cloud)) throw Error("ChatGPT access is available on the Personal JNotes website.");
  const { data: { session } } = await cloud.api.auth.getSession();
  if (!session) throw Error("Sign back in to manage ChatGPT access.");
  const response = await fetch("/chatgpt/" + endpoint, {
    method: "POST", cache: "no-store", redirect: "error",
    headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (response.status === 409) throw Error("JNotes changed during this request. Try again after sync.");
  if (!response.ok) throw Error("ChatGPT access is temporarily unavailable.");
  return await response.json() as T;
}

export async function approveChatGpt(cloud: Cloud, oauth: Record<string, string>, shareNotes: boolean) {
  await cloud.refresh();
  const notes = shareNotes ? projectNotes(cloud.entries.values()) : undefined;
  const { redirect } = await sendChatGpt<{ redirect: string }>(cloud, "approve", {
    oauth, projectionVersion: 2, epoch: cloud.vault.epoch, cursor: cloud.cursor, tasks: projectTasks(cloud.entries.values(), cloud.cursor), notes,
  });
  const url = new URL(redirect);
  if (url.origin + url.pathname !== callback || !url.searchParams.has("code"))
    throw Error("Invalid ChatGPT return address.");
  window.location.replace(url.href);
}

type PendingAction = {
  id: string; grant: string; epoch: string; kind: "create" | "complete" | "trash" | "movie_update";
  target: string; requestedAt: string; title?: string; description?: string;
};

async function applyNextAction(cloud: Cloud, status: ChatGptStatus) {
  const { action } = await sendChatGpt<{ action: PendingAction | null }>(cloud, "pending", { grant: status.grant, trash: true, movieUpdate: true });
  if (!action || action.epoch !== cloud.vault.epoch || action.grant !== status.grant) return false;
  const entry = cloud.entries.get(action.target);
  const changes: { payload: Payload; revision: number }[] = [];
  const trash = action.kind === "trash";
  let skipped = false;
  if (action.kind === "create") {
    if (entry || typeof action.title !== "string") skipped = true;
    else {
      const at = new Date(action.requestedAt).toISOString();
      changes.push({ revision: 0, payload: {
        ...newPayload("task", action.title), description: action.description ?? "", id: action.target, created_at: at, modified_at: at, order: Date.parse(at),
      } });
    }
  } else if (!entry || entry.remote.deleted || entry.payload.kind !== "task") skipped = true;
  else if (action.kind === "movie_update") {
    if(entry.payload.completed_at || !entry.payload.title.startsWith("🎬 ") || (action.title !== undefined && !action.title.startsWith("🎬 "))) skipped=true;
    else changes.push({revision:entry.remote.revision,payload:{...entry.payload,
      title:action.title??entry.payload.title,description:action.description??entry.payload.description,modified_at:new Date(action.requestedAt).toISOString()}});
  } else if (trash) {
    if (entry.payload.completed_at) skipped = true;
    else changes.push({ payload: entry.payload, revision: entry.remote.revision });
  } else if (!entry.payload.completed_at) {
    const { completed, next } = completeRepeatingTask(entry.payload, new Date(action.requestedAt).toISOString());
    changes.push({ payload: completed, revision: entry.remote.revision });
    if (next && !cloud.entries.has(next.id)) changes.push({ payload: next, revision: 0 });
  }
  const envelopes = await Promise.all(changes.map(async ({ payload, revision }) => ({
    id: payload.id, revision, envelope: await seal(
      cloud.key, cloud.vault.key_id, jsonBytes(payload),
      recordAAD(cloud.bootstrap.deployment_id, cloud.owner, cloud.vault.key_id, payload.id, revision + 1, trash),
    ),
  })));
  const result = await cloud.rpc<{ status: string }>("chatgpt_apply_task_action", {
    p_grant: action.grant, p_action: action.id, p_epoch: action.epoch, p_cursor: status.highWater,
    p_device: cloud.device, p_changes: envelopes, p_skipped: skipped,
  });
  return result.status === "applied" && changes.length > 0;
}

const refreshing = new WeakSet<Cloud>();

export async function refreshChatGpt(cloud: Cloud) {
  if (!chatGptAvailable(cloud) || refreshing.has(cloud)) return;
  refreshing.add(cloud);
  try {
    let status = await cloud.rpc<ChatGptStatus>("chatgpt_todo_status");
    if (!status.grant || !status.linked || cloud.cursor !== status.highWater) return;
    if (status.canWrite && status.hasPending && !cloud.pending.size && !cloud.conflicts.size) {
      if (await applyNextAction(cloud, status)) {
        await cloud.refresh(false);
        status = await cloud.rpc<ChatGptStatus>("chatgpt_todo_status");
      }
    }
    const { grant, linked, cursor, highWater, projectionVersion } = status;
    if (!grant || !linked || (cursor === highWater && projectionVersion === 2) || cloud.cursor !== highWater) return;
    if ([...cloud.entries.values()].some(({ remote }) => remote.seq > highWater)) return;
    await sendChatGpt(cloud, "replace", {
      grant, epoch: cloud.vault.epoch, cursor: highWater, projectionVersion: 2,
      tasks: projectTasks(cloud.entries.values(), highWater),
    });
  } finally {
    refreshing.delete(cloud);
  }
}

export function disconnectChatGpt(cloud: Cloud) {
  return sendChatGpt(cloud, "revoke", {});
}
