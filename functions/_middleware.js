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
]);

export function onRequest({ request, next }) {
  const url = new URL(request.url);
  if (!paths.has(url.pathname)) return next();
  if (url.origin !== production) return new Response(null, { status: 404 });
  const headers = new Headers();
  for (const name of ["authorization", "content-type", "mcp-protocol-version"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  return fetch(edge + url.pathname, {
    method: request.method,
    headers,
    body: request.body,
    redirect: "error",
  });
}
