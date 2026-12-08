import { decodeDirectBytes } from "./direct-crypto.ts";
import { createHandler, HttpError } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL");
const adminKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!url || !adminKey) throw new Error("Missing JNotes service configuration");

const origin = Deno.env.get("JNOTES_EDITOR_ORIGIN");
const privateKey = Deno.env.get("JNOTES_EDGE_SIGN_PKCS8");
const keyId = Deno.env.get("JNOTES_EDGE_KEY_ID");
const issuer = Deno.env.get("JNOTES_EDGE_ISSUER");
const audience = Deno.env.get("JNOTES_EDITOR_AUDIENCE");
const pins = Deno.env.get("JNOTES_RECIPIENT_PINS");
const hosted = origin && privateKey && keyId && issuer && audience && pins ? {
  origin, keyId, issuer, audience, pins: new Map<string, string>(Object.entries(JSON.parse(pins))),
  signingKey: (async () => {
    const material = decodeDirectBytes(privateKey);
    try { return await crypto.subtle.importKey("pkcs8", material, "Ed25519", false, ["sign"]); }
    finally { material.fill(0); }
  })(),
} : undefined;

Deno.serve(createHandler(async (name, body, authorization) => {
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: adminKey, Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new HttpError(response.status === 401 || response.status === 403 ? 401 : 503);
  return await response.json();
}, adminKey, hosted, Deno.env.get("JNOTES_PERSONAL_ORIGIN")));
