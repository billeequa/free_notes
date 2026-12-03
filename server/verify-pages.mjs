import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

/** Reject stale deployments and Work redirects back into the Personal entry. */
export async function checkPages(index, origin, fetcher = fetch) {
  const assets = [...index.matchAll(/src="([^"]+\.js)"/g)].map(match => match[1]);
  if (!assets.length) throw Error("No built application bundle found");
  for (const [path, workOnly] of [["/", false], ["/work", true]]) {
    const response = await fetcher(origin + path + "?bundle=" + encodeURIComponent(assets[0]), {
      cache: "no-store", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw Error(path + " returned " + response.status);
    const target = new URL(response.url);
    if (target.origin !== origin || (workOnly && !/^\/work\/?$/.test(target.pathname)))
      throw Error("Work route redirected outside its entry");
    const html = await response.text();
    if (!assets.every(asset => html.includes(asset))) throw Error(path + " still serves a different app bundle");
    const pinned = /name=["']?jnotes-workspace["']?\s+content=["']?work["']?/.test(html);
    if (pinned !== workOnly) throw Error(path + " has the wrong notebook entry");
  }
}

// Check the deployed Worker as well as the static bundle. Pages can
// successfully publish static assets while a Function fails at runtime.
export async function checkChatGptRoutes(origin, fetcher = fetch) {
  const routes = [
    ["/.well-known/oauth-protected-resource/mcp", "GET"],
    ["/.well-known/oauth-authorization-server", "GET"],
    ["/mcp", "POST"],
  ];
  const [resource, oauth, mcp] = await Promise.all(routes.map(([path, method]) =>
    fetcher(origin + path, {
      method, cache: "no-store", signal: AbortSignal.timeout(15000),
      ...(method === "POST" && {
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      }),
    }),
  ));
  if (!resource.ok || (await resource.json()).resource !== origin + "/mcp")
    throw Error("ChatGPT protected resource metadata is unavailable");
  if (!oauth.ok || (await oauth.json()).issuer !== origin)
    throw Error("ChatGPT OAuth issuer metadata is unavailable");
  const challenge = mcp.headers.get("www-authenticate");
  if (mcp.status !== 401 || !challenge?.includes(origin + "/.well-known/oauth-protected-resource/mcp"))
    throw Error("ChatGPT MCP authorization challenge is unavailable");

  const widget = "https://mcp-endpoint-" + createHash("sha256").update(origin + "/mcp").digest("hex").slice(0, 32)
    + ".web-sandbox.oaiusercontent.com";
  const [notes, card] = await Promise.all([
    fetcher(origin + "/chatgpt/notes", { method: "POST", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "history" }) }),
    fetcher(origin + "/chatgpt/note-card", { method: "OPTIONS", cache: "no-store", signal: AbortSignal.timeout(15000),
      headers: { Origin: widget, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type" } }),
  ]);
  if (notes.status !== 401) throw Error("JNotes owner note authorization route is unavailable");
  if (card.status !== 204 || card.headers.get("access-control-allow-origin") !== widget)
    throw Error("JNotes approval card route is unavailable");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const index = await readFile(fileURLToPath(new URL("../web/dist/index.html", import.meta.url)), "utf8");
  const origin = "https://j4notes.pages.dev";
  let last;
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      await checkPages(index, origin);
      await checkChatGptRoutes(origin);
      console.log("Verified production Personal, Work, and ChatGPT routes at " + origin);
      process.exit(0);
    } catch (error) {
      last = error;
      console.log("Waiting for Pages production: " + error.message);
    }
    if (attempt < 39) await new Promise(resolve => setTimeout(resolve, 15000));
  }
  throw last;
}
