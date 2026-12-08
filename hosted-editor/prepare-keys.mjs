import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const [environment, personal, worker, directory, keyNumber = "1"] = process.argv.slice(2);
if (!["staging", "production"].includes(environment) || !directory || !/^[1-9][0-9]*$/.test(keyNumber))
  throw Error("Usage: node prepare-keys.mjs staging|production <Personal HTTPS origin> <Worker HTTPS origin> <new private directory under system temp> [key version]");
function origin(value) {
  const url = new URL(value);
  if (url.origin !== value || url.protocol !== "https:") throw Error("Expected bare HTTPS origin");
  return value;
}
const personalOrigin = origin(personal);
const workerOrigin = origin(worker);
const out = resolve(directory);
if (!out.startsWith(resolve(tmpdir()) + "/")) throw Error("Choose a fresh private temporary directory");
await mkdir(out, { mode: 0o700 });
const rsa = generateKeyPairSync("rsa", { modulusLength: 3072, publicExponent: 65537 });
const ed = generateKeyPairSync("ed25519");
const publicDer = rsa.publicKey.export({ type: "spki", format: "der" });
const keyVersion = `cloudflare/jnotes-hosted/${environment}/versions/${keyNumber}`;
const fingerprint = createHash("sha256").update(publicDer).digest("base64");
const pins = JSON.stringify({ [keyVersion]: fingerprint });
const key = (object, type) => object.export({ type, format: "der" }).toString("base64");
const variables = {
  JNOTES_EDGE_ISSUER: personalOrigin,
  JNOTES_EDITOR_AUDIENCE: "jnotes-hosted-" + environment,
  JNOTES_EDGE_KEY_ID: environment + "-" + keyNumber,
};
const edge = { ...variables, JNOTES_PERSONAL_ORIGIN: personalOrigin, JNOTES_EDITOR_ORIGIN: workerOrigin,
  JNOTES_EDGE_SIGN_PKCS8: key(ed.privateKey, "pkcs8"), JNOTES_RECIPIENT_PINS: pins };
const secrets = { JNOTES_EDGE_VERIFY_SPKI: key(ed.publicKey, "spki"), JNOTES_RECIPIENT_PINS: pins,
  JNOTES_WRAPPING_KEYS: JSON.stringify({ [keyVersion]: key(rsa.privateKey, "pkcs8") }),
  JNOTES_FINGERPRINT_KEY: randomBytes(32).toString("base64") };
const write = (file, data) => writeFile(join(out, file), data + "\n", { flag: "wx", mode: 0o600 });
const json = (value) => JSON.stringify(value, null, 2);
await write("recipient.json", json({ keyVersion, fingerprint, spki: publicDer.toString("base64") }));
await write("public-pins.json", pins);
await write("worker-vars.json", json(variables));
await write("worker-secrets.json", json(secrets));
await write("edge.env", Object.entries(edge).map(([name, value]) => name + "='" + value + "'").join("\n"));
console.log("Prepared separate Worker and Edge secret files, public recipient, and public trust pin.");
