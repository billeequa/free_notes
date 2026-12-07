import { readFile, writeFile } from "node:fs/promises";

const {
  JNOTES_HOSTED_TARGET: target,
  JNOTES_HYPERDRIVE_ID: hyperdrive,
  JNOTES_RATE_LIMIT_NAMESPACE: rateLimit,
  JNOTES_EDGE_ISSUER: issuer,
  JNOTES_EDGE_KEY_ID: keyId,
  JNOTES_HOSTED_WORKER_ORIGIN: workerOrigin,
} = process.env;

if (target !== "staging" && target !== "production") throw Error("Expected staging or production");
const deploymentBranch = target === "staging" ? "hosted-note-editing" : "main";
if (process.env.WORKERS_CI === "1" && process.env.WORKERS_CI_BRANCH !== deploymentBranch)
  throw Error(`Deploy ${target} from ${deploymentBranch} only`);
if (process.env.CF_PAGES === "1" && process.env.CF_PAGES_BRANCH !== deploymentBranch)
  throw Error(`Deploy ${target} from ${deploymentBranch} only`);

if (!/^[\da-f]{32}$/.test(hyperdrive ?? "") || /^0+$/.test(hyperdrive))
  throw Error("Set the Hyperdrive ID for this environment");
if (!/^[1-9]\d{0,9}$/.test(rateLimit ?? "")) throw Error("Set the rate limit namespace for this environment");
if (!new RegExp(`^${target}-[1-9]\\d*$`).test(keyId ?? "")) throw Error("Set the signing key ID for this environment");

function httpsOrigin(value, name) {
  const url = new URL(value ?? "invalid");
  if (url.protocol !== "https:" || url.origin !== value) throw Error(`Set a bare HTTPS origin for ${name}`);
  return url;
}

const worker = httpsOrigin(workerOrigin, "the Worker");
const edge = httpsOrigin(issuer, "the Edge issuer");
const name = "jnotes-hosted-editor-" + target;
if (!worker.hostname.startsWith(name + ".") || !worker.hostname.endsWith(".workers.dev"))
  throw Error(`The Worker origin must identify ${name}`);
if (target === "production" ? edge.hostname !== "j4notes.pages.dev" : !edge.hostname.startsWith("jnotes-hosted-staging."))
  throw Error("The Edge issuer does not match the deployment environment");

const example = JSON.parse(await readFile(new URL("./wrangler.example.jsonc", import.meta.url), "utf8"));
const { limits: _planSpecificLimits, ...configuration } = example;
configuration.name = name;
configuration.keep_vars = true;
configuration.hyperdrive[0].id = hyperdrive;
configuration.ratelimits[0].namespace_id = rateLimit;
configuration.vars = {
  JNOTES_EDGE_ISSUER: issuer,
  JNOTES_EDITOR_AUDIENCE: "jnotes-hosted-" + target,
  JNOTES_EDGE_KEY_ID: keyId,
};
await writeFile(new URL("./wrangler.local.jsonc", import.meta.url), JSON.stringify(configuration, null, 2) + "\n");
