import { readFile } from "node:fs/promises";
import { Client } from "pg";
import { decodeDirectBytes } from "../supabase/functions/chatgpt-todo/direct-crypto.ts";
import { importHostedRecipient, rewrapHosted, type HostedContext } from "../supabase/functions/chatgpt-todo/hosted-crypto.ts";

const [privateKeysPath, recipientPath, previous] = process.argv.slice(2);
if (!privateKeysPath || !recipientPath || !previous || !process.env.JNOTES_ROTATION_DATABASE_URL)
  throw Error("Supply private-key map, verified next recipient file, previous version and JNOTES_ROTATION_DATABASE_URL");
const next = JSON.parse(await readFile(recipientPath, "utf8")) as { keyVersion: string; spki: string; fingerprint: string };
if (process.env.JNOTES_ROTATION_FINGERPRINT !== next.fingerprint) throw Error("Next recipient fingerprint mismatch");
const pinned = new Map([[next.keyVersion, next.fingerprint]]);
const recipient = await importHostedRecipient(next.spki, next, pinned);
const privateKeys: Record<string, string> = JSON.parse(await readFile(privateKeysPath, "utf8"));
const bytes = decodeDirectBytes(privateKeys[previous]);
const rsa = { name: "RSA-OAEP", hash: "SHA-256" };
const key = await crypto.subtle.importKey("pkcs8", bytes, rsa, false, ["decrypt"]).finally(() => bytes.fill(0));
const db = new Client({ connectionString: process.env.JNOTES_ROTATION_DATABASE_URL, connectionTimeoutMillis: 5000,
  statement_timeout: 5000, ssl: { rejectUnauthorized: true } });
await db.connect();
try {
  const versions = { previous, next: next.keyVersion };
  const sql = async (action: string, fields: Record<string, unknown>) =>
    (await db.query("select jnotes_private.hosted_note_rotate($1,$2::jsonb) as v",
      [action, JSON.stringify({ ...versions, ...fields })])).rows[0].v;
  let after: string | undefined;
  let changed = 0;
  let rotated = 0;
  for (;;) {
    const page = await sql("list", { after });
    if (page.status !== "ready") throw Error("Active database recipient changed during rotation");
    for (const { noteId, wrappedKey, envelopeDigest, ...metadata } of page.items) {
      const context: HostedContext = { ...metadata, id: noteId, deleted: false };
      const wrapped = await rewrapHosted(context, { keyVersion: previous, format: 1, envelopeDigest, wrappedKey },
        new Set([previous]), async (_version, ciphertext) => new Uint8Array(await crypto.subtle.decrypt(rsa, key, ciphertext)),
        recipient);
      const result = await sql("commit", { noteId, envelopeDigest, ...metadata, wrappedKey: wrapped });
      if (result.status === "rotated") rotated++;
      else changed++;
      after = noteId;
    }
    if (page.items.length < 25) break;
  }
  console.log(JSON.stringify({ rotated, changed }));
} finally { await db.end(); }
