import { createHandler, HttpError } from "./handler.ts";

const url = Deno.env.get("SUPABASE_URL");
const adminKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
if (!url || !adminKey) throw new Error("Missing JNotes service configuration");

Deno.serve(createHandler(async (name, body, authorization) => {
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: adminKey, Authorization: authorization, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new HttpError(response.status === 401 || response.status === 403 ? 401 : 503);
  return await response.json();
}, adminKey));
