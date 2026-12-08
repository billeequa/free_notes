import { decodeDirectBytes, encodeDirectBytes } from "./direct-crypto.ts";

export type HostedRoute = "/v1/note/read" | "/v1/note/edit" | "/v1/note/status";
type Trust = { issuer: string; audience: string; keyId: string };
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const maxBody = 3_200_000;
const header = (field: string) => "x-jnotes-" + field;
export const hostedUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export class HostedTransportError extends Error {
  constructor(readonly status: number) {
    super("Invalid hosted editor request");
  }
}

async function signedContext(trust: Trust, path: HostedRoute, body: Uint8Array<ArrayBuffer>, start: number,
  end: number, nonce: string) {
  const digest = encodeDirectBytes(new Uint8Array(await crypto.subtle.digest("SHA-256", body)));
  return encoder.encode(JSON.stringify(["jnotes.hosted.request", 1,
    trust.keyId, trust.issuer, trust.audience, "POST", path, digest, start, end, nonce]));
}

export async function signHostedRequest(origin: string, trust: Trust, key: CryptoKey, path: HostedRoute,
  value: Record<string, unknown>, clock = Date.now): Promise<Request> {
  const url = new URL(path, origin);
  if (url.protocol !== "https:") throw new HostedTransportError(400);
  const body = encoder.encode(JSON.stringify(value));
  const issuedAt = Math.floor(clock() / 1000);
  const expiry = issuedAt + 45;
  const nonce = crypto.randomUUID();
  if (body.length > maxBody) throw new HostedTransportError(413);
  const signature = new Uint8Array(await crypto.subtle.sign("Ed25519", key,
    await signedContext(trust, path, body, issuedAt, expiry, nonce)));
  return new Request(url, { method: "POST", body, redirect: "error",
    headers: { "content-type": "application/json", [header("signature")]: encodeDirectBytes(signature),
      [header("key-id")]: trust.keyId, [header("issued-at")]: String(issuedAt), [header("expires-at")]: String(expiry),
      [header("nonce")]: nonce } });
}

async function boundedBody(request: Request) {
  const indicated = Number(request.headers.get("content-length"));
  if (indicated > maxBody) throw new HostedTransportError(413);
  const reader = request.body?.getReader();
  if (!reader) throw new HostedTransportError(400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBody) throw new HostedTransportError(413);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}

export async function verifyHostedRequest(
  request: Request, trust: Trust, key: CryptoKey,
  takeNonce: (nonce: string, expiry: Date) => Promise<boolean>, clock = Date.now,
) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (request.method !== "POST" || url.search || !["/v1/note/read", "/v1/note/edit", "/v1/note/status"].includes(path))
    throw new HostedTransportError(404);
  const nonce = request.headers.get(header("nonce")) ?? "";
  const issued = request.headers.get(header("issued-at")) ?? "";
  const expires = request.headers.get(header("expires-at")) ?? "";
  const supplied = request.headers.get(header("signature")) ?? "";
  const now = Math.floor(clock() / 1000);
  const start = Number(issued);
  const end = Number(expires);
  if (request.headers.get(header("key-id")) !== trust.keyId || !hostedUuid.test(nonce) || !/^\d{10}$/.test(issued) ||
      !/^\d{10}$/.test(expires) || end <= start || end - start > 60 || start > now + 5 || end <= now ||
      !/^[A-Za-z0-9+/]{86}==$/.test(supplied)) throw new HostedTransportError(401);
  const body = await boundedBody(request);
  if (!await crypto.subtle.verify("Ed25519", key, decodeDirectBytes(supplied),
    await signedContext(trust, path as HostedRoute, body, start, end, nonce))) throw new HostedTransportError(401);
  if (!await takeNonce(nonce, new Date(end * 1000))) throw new HostedTransportError(401);
  let value: unknown;
  try { value = JSON.parse(decoder.decode(body)); }
  catch { throw new HostedTransportError(400); }
  finally { body.fill(0); }
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new HostedTransportError(400);
  return { path: path as HostedRoute, value: value as Record<string, unknown> };
}
