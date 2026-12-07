import { Client } from "pg";
import { decodeDirectBytes } from "../supabase/functions/chatgpt-todo/direct-crypto.ts";
import { createHostedEditor } from "./editor.ts";

interface Env {
  INGRESS: { limit(input: { key: string }): Promise<{ success: boolean }> };
  HYPERDRIVE: { connectionString: string };
  JNOTES_EDGE_ISSUER: string;
  JNOTES_EDITOR_AUDIENCE: string;
  JNOTES_EDGE_KEY_ID: string;
  JNOTES_EDGE_VERIFY_SPKI: string;
  JNOTES_WRAPPING_KEYS: string;
  JNOTES_RECIPIENT_PINS: string;
  JNOTES_FINGERPRINT_KEY: string;
}

const rsa = { name: "RSA-OAEP", hash: "SHA-256" };

async function importKey(format: "spki" | "pkcs8" | "raw", value: string, algorithm: string | RsaHashedImportParams | HmacImportParams,
  usage: KeyUsage) {
  const bytes = decodeDirectBytes(value);
  try { return await crypto.subtle.importKey(format, bytes, algorithm, false, [usage]); }
  finally { bytes.fill(0); }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    let db: Client | undefined;
    async function connection() {
      if (db) return db;
      db = new Client({ connectionString: env.HYPERDRIVE.connectionString, connectionTimeoutMillis: 4000,
        statement_timeout: 5000, query_timeout: 6000, application_name: "jnotes_hosted_editor" });
      await db.connect();
      return db;
    }
    try {
      const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
      if (!(await env.INGRESS.limit({ key: ip })).success)
        return Response.json({ status: "temporarily_unavailable" }, { status: 429, headers: { "cache-control": "no-store" } });
      const trusted = new Map<string, string>(Object.entries(JSON.parse(env.JNOTES_RECIPIENT_PINS)));
      const publicKey = await importKey("spki", env.JNOTES_EDGE_VERIFY_SPKI, "Ed25519", "verify");
      const fingerprintKey = await importKey("raw", env.JNOTES_FINGERPRINT_KEY, { name: "HMAC", hash: "SHA-256" }, "sign");
      const editor = createHostedEditor({
        transport: { issuer: env.JNOTES_EDGE_ISSUER, audience: env.JNOTES_EDITOR_AUDIENCE,
          keyId: env.JNOTES_EDGE_KEY_ID, publicKey },
        fingerprintKey, recipientPins: trusted,
        async sql(action, args) {
          const result = await (await connection()).query(
            "select jnotes_private.hosted_note_worker($1,$2::jsonb) as value", [action, JSON.stringify(args)]);
          return result.rows[0].value;
        },
        async takeNonce(id, expiry) {
          const result = await (await connection()).query(
            "select jnotes_private.hosted_note_take_nonce($1::uuid,$2::timestamptz) as value", [id, expiry]);
          return result.rows[0].value === true;
        },
        async unwrap(version, ciphertext) {
          const keys = JSON.parse(env.JNOTES_WRAPPING_KEYS) as Record<string, string>;
          if (!trusted.has(version) || !Object.hasOwn(keys, version)) throw Error("Unknown hosted recipient");
          const key = await importKey("pkcs8", keys[version], rsa, "decrypt");
          if ((key.algorithm as RsaHashedKeyAlgorithm).modulusLength !== 3072) throw Error("Invalid hosted recipient");
          return new Uint8Array(await crypto.subtle.decrypt(rsa, key, ciphertext));
        },
      });
      return await editor(request);
    } catch {
      return Response.json({ status: "temporarily_unavailable" }, { status: 503, headers: { "cache-control": "no-store" } });
    } finally {
      // Keep driver lifetime inside the request and do not surface database error detail.
      if (db) await db.end().catch(() => {});
    }
  },
};
