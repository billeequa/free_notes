import type { Cloud, Entry } from "./client";

const origin = "https://j4notes.pages.dev";
const cloudOrigin = "https://aqamrwetutembtrxrfso.supabase.co";
const callback = "https://chatgpt.com/connector_platform_oauth_redirect";

export type ChatGptStatus = { grant: string | null; linked: boolean; cursor: number | null; highWater: number };

export function chatGptAvailable(cloud: Cloud) {
  return cloud.workspace === "personal" && window.location.origin === origin &&
    new URL(cloud.config.supabase_url).origin === cloudOrigin;
}

export function chatGptAuthorization(params: URLSearchParams) {
  for (const key of params.keys()) if (params.getAll(key).length !== 1) return null;
  const request = Object.fromEntries(params);
  if (request.client_id !== "https://chatgpt.com/oauth/client.json" || request.redirect_uri !== callback ||
      request.resource !== origin + "/mcp" || request.response_type !== "code" ||
      (request.scope !== undefined && request.scope !== "tasks:read") || request.code_challenge_method !== "S256" ||
      !/^[A-Za-z0-9_-]{43}$/.test(request.code_challenge ?? "") || !request.state || request.state.length > 2048)
    return null;
  return request;
}

export function chatGptDenial(request: Record<string, string>) {
  const url = new URL(callback);
  url.search = new URLSearchParams({ error: "access_denied", state: request.state, iss: origin }).toString();
  return url.href;
}

function projectTasks(entries: Iterable<Entry>, cursor: number) {
  return [...entries]
    .filter(({ payload, remote }) =>
      remote.seq <= cursor && !remote.deleted && payload.kind === "task" && !payload.completed_at)
    .sort((a, b) => a.payload.order - b.payload.order || a.payload.id.localeCompare(b.payload.id))
    .map(({ payload }) => ({
      title: payload.title,
      flags: payload.flagged && !payload.flags.length ? ["legacy"] : payload.flags,
      repeating: payload.repeat_on_complete === true,
    }));
}

async function send<T>(cloud: Cloud, endpoint: string, body: object): Promise<T> {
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

export async function approveChatGpt(cloud: Cloud, oauth: Record<string, string>) {
  await cloud.refresh();
  const { redirect } = await send<{ redirect: string }>(cloud, "approve", {
    oauth, epoch: cloud.vault.epoch, cursor: cloud.cursor, tasks: projectTasks(cloud.entries.values(), cloud.cursor),
  });
  const url = new URL(redirect);
  if (url.origin + url.pathname !== callback || !url.searchParams.has("code"))
    throw Error("Invalid ChatGPT return address.");
  window.location.replace(url.href);
}

export async function refreshChatGpt(cloud: Cloud) {
  if (!chatGptAvailable(cloud)) return;
  const { grant, linked, cursor, highWater } = await cloud.rpc<ChatGptStatus>("chatgpt_todo_status");
  if (!grant || !linked || cursor === highWater || cloud.cursor !== highWater) return;
  // A local save may be ahead of the last complete pull. Publish only a
  // projection of one complete, committed cloud cursor.
  if ([...cloud.entries.values()].some(({ remote }) => remote.seq > highWater)) return;
  await send(cloud, "replace", {
    grant, epoch: cloud.vault.epoch, cursor: highWater, tasks: projectTasks(cloud.entries.values(), highWater),
  });
}

export function disconnectChatGpt(cloud: Cloud) {
  return send(cloud, "revoke", {});
}
