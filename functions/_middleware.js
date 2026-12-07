const production = "https://j4notes.pages.dev";
const edge = "https://aqamrwetutembtrxrfso.supabase.co/functions/v1/chatgpt-todo";
const paths = new Set([
  "/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/chatgpt/token",
  "/chatgpt/approve",
  "/chatgpt/replace",
  "/chatgpt/revoke",
  "/chatgpt/pending",
  "/chatgpt/notes",
]);

export async function onRequest({ request, next, env }) {
  const url = new URL(request.url);
  if (!paths.has(url.pathname)) return next();
  const personal = env?.JNOTES_PERSONAL_ORIGIN ?? production;
  const configuredEdge = env?.JNOTES_EDGE_URL ?? edge;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/chatgpt-todo$/.test(configuredEdge))
    return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  if (url.origin !== personal) return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  const headers = new Headers();
  for (const name of ["authorization", "content-type", "mcp-protocol-version", "origin", "access-control-request-method", "access-control-request-headers"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  // Some Pages deployments use runtimes that only accept manual/follow.
  // Never forward an upstream redirect or credentials to another origin.
  try {
    const response = await fetch(configuredEdge + url.pathname, {
      method: request.method,
      headers,
      body: request.body,
      redirect: "manual",
    });
    if (response.status < 300 || response.status >= 400) {
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "no-store");
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
    }
  } catch {
    // Return the same generic failure for unavailable or redirected upstreams.
  }
  return Response.json({ error: "temporarily_unavailable" }, {
    status: 502,
    headers: { "Cache-Control": "no-store" },
  });
}
