import test from "node:test";
import assert from "node:assert/strict";
import { createHash, privateDecrypt, constants, generateKeyPairSync } from "node:crypto";
import { createHostedEditor } from "./editor.ts";
import { applyHostedChange, hostedChunk, parseHostedChange } from "../supabase/functions/chatgpt-todo/hosted-text.ts";
import { hostedContextBytes, importHostedRecipient, openHosted, sealHosted } from "../supabase/functions/chatgpt-todo/hosted-crypto.ts";
import { decodeRecord, directPublicKey } from "../protocol/direct.ts";
import { newPayload } from "../protocol/types.ts";
import { signHostedRequest } from "../supabase/functions/chatgpt-todo/hosted-transport.ts";

const uuid = () => crypto.randomUUID();
const version = "cloudflare/jnotes-hosted/test/versions/1";
const target = { deployment: uuid(), epoch: uuid(), owner: uuid(), keyId: uuid(), id: uuid(),
  generation: uuid(), deleted: false, revision: 7 };

test("hosted wraps interoperate with independent OpenSSL OAEP and the ordinary vault reader", async () => {
  const key = new Uint8Array(32).fill(9);
  const vault = await directPublicKey(key);
  const rsa = generateKeyPairSync("rsa", { modulusLength: 3072 });
  const der = rsa.publicKey.export({ format: "der", type: "spki" });
  const fingerprint = createHash("sha256").update(der).digest("base64");
  const descriptor = { keyVersion: version, fingerprint };
  const pins = new Map([[version, fingerprint]]);
  await assert.rejects(importHostedRecipient(der.toString("base64"), descriptor, new Map()));
  const recipient = await importHostedRecipient(der.toString("base64"), descriptor, pins);
  const payload = { ...newPayload("note", "Synthetic test"), id: target.id, body: "\uFEFF🧪\r\nJosé\nعربية", extra: { stable: true } };
  const { envelope, wrapper } = await sealHosted(vault, target, payload, recipient);
  const other = await sealHosted(vault, target, payload, recipient);
  assert.notEqual(envelope.ephemeral_key, other.envelope.ephemeral_key);
  assert.notEqual(envelope.nonce, other.envelope.nonce);
  const digest = createHash("sha256").update(JSON.stringify([2, envelope.algorithm, target.keyId,
    envelope.ephemeral_key, envelope.nonce, envelope.ciphertext_with_tag])).digest("base64");
  assert.equal(wrapper.envelopeDigest, digest);
  const expectedContext = JSON.stringify(["jnotes.hosted.head", 1, target.deployment, target.owner, "personal", target.epoch,
    target.keyId, target.id, target.revision, target.generation, version, digest]);
  assert.equal(Buffer.from(hostedContextBytes(target, version, digest)).toString(), expectedContext);
  const unwrap = async (_version: string, ciphertext: Uint8Array<ArrayBuffer>) => {
    const bytes = privateDecrypt({ key: rsa.privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, ciphertext);
    assert.equal(bytes.length, 68);
    assert.equal(bytes.subarray(0, 4).toString(), "JNH1");
    assert.deepEqual(bytes.subarray(4, 36), createHash("sha256").update(expectedContext).digest());
    return bytes;
  };
  const allowed = new Set([version]);
  assert.deepEqual(await openHosted(target, envelope, wrapper, allowed, unwrap), payload);
  const ordinary = await decodeRecord(key, target, { id: target.id, deleted: false, revision: target.revision, seq: 8, envelope });
  assert.equal(ordinary.body, payload.body);
  for (const field of ["deployment", "epoch", "owner", "keyId", "id", "generation"] as const) {
    await assert.rejects(openHosted({ ...target, [field]: uuid() }, envelope, wrapper, allowed, unwrap), field);
  }
  await assert.rejects(openHosted({ ...target, revision: 8 }, envelope, wrapper, allowed, unwrap));
  await assert.rejects(openHosted({ ...target, deleted: true }, envelope, wrapper, allowed, unwrap));
  await assert.rejects(openHosted(target, envelope, other.wrapper, allowed, unwrap));
  await assert.rejects(openHosted(target, { ...envelope, source: undefined }, wrapper, allowed, unwrap));
  await assert.rejects(openHosted(target, envelope, { ...wrapper, wrappedKey: "A".repeat(512) }, allowed, unwrap));
  await assert.rejects(openHosted(target, envelope, wrapper, new Set(), unwrap));
});

test("exact UTF-8 offsets preserve BOM, CRLF, combining marks and high Unicode", () => {
  const payload = { ...newPayload("note", "Document"), body: "\uFEFF🧪o\u0301\r\nعربية" };
  const offset = Buffer.byteLength("\uFEFF🧪");
  const modified = applyHostedChange(payload, parseHostedChange({ replaceRange: {
    startByte: offset, endByte: offset, text: "!" } }, false), new Date().toISOString());
  assert.equal(modified.payload.body, "\uFEFF🧪!o\u0301\r\nعربية");
  assert.equal(modified.start, offset);
  assert.equal(modified.end, offset + 1);
  assert.throws(() => hostedChunk(payload.body, 4), /invalid_input/);
  assert.throws(() => applyHostedChange(payload, { replaceRange: { startByte: 1, endByte: 1, text: "" } }, ""), /invalid_input/);
  assert.throws(() => parseHostedChange({ body: "\ud800" }, false), /invalid_input/);
  assert.throws(() => parseHostedChange({ body: "\0" }, false), /invalid_input/);
  assert.throws(() => parseHostedChange({ body: "", replaceRange: { startByte: 0, endByte: 0, text: "" } }, false), /invalid_input/);
  assert.throws(() => parseHostedChange({ body: "a".repeat(61_441) }, false), /too_large/);
  assert.doesNotThrow(() => parseHostedChange({ title: "🧪".repeat(500) }, false));
  assert.throws(() => parseHostedChange({ title: "🧪".repeat(501) }, false), /invalid_input/);
  const large = "x".repeat(61_439) + "🧪\r\n";
  const head = hostedChunk(large, 0);
  assert.equal(head.complete, false);
  assert.equal(head.end, 61_439);
  assert.equal(head.body + hostedChunk(large, head.end).body, large);
  assert.equal(applyHostedChange(payload, parseHostedChange({ body: "" }, false), "").payload.body, "");
});

test("unsigned, modified, wrong-audience, expired, oversized and replayed requests fail closed", async () => {
  const ed = await crypto.subtle.generateKey("Ed25519", false, ["sign", "verify"]) as CryptoKeyPair;
  const hmac = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const trust = { issuer: "edge", audience: "staging", keyId: "test-signing" };
  const url = "https://test.example";
  const seen = new Set<string>();
  let calls = 0;
  const worker = createHostedEditor({ sql: async () => { calls++; return { status: "missing" }; },
    fingerprintKey: hmac, recipientPins: new Map(), transport: { ...trust, publicKey: ed.publicKey },
    unwrap: async () => { throw Error("should not unwrap"); },
    async takeNonce(nonce) { const fresh = !seen.has(nonce); seen.add(nonce); return fresh; },
  });
  const args = { requestId: uuid(), chat: "fixture", accessHash: "fixture" };
  const route = "/v1/note/status";
  const good = await signHostedRequest(url, trust, ed.privateKey, route, args);
  const unsigned = new Request(url + route, { method: "POST", body: "{}" });
  const tampered = new Request(good.url, { method: "POST", headers: good.headers, body: JSON.stringify({ ...args, chat: "wrong" }) });
  const expired = await signHostedRequest(url, trust, ed.privateKey, route, args, () => Date.now() - 60_000);
  const wrong = await signHostedRequest(url, { ...trust, audience: "production" }, ed.privateKey, route, args);
  const exceeds = new Request(good.url, { method: "POST", headers: good.headers, body: "z".repeat(3_200_001) });
  for (const denied of [unsigned, tampered, expired, wrong]) assert.equal((await worker(denied)).status, 401);
  assert.equal((await worker(exceeds)).status, 413);
  assert.equal(seen.size, 0);
  assert.equal(calls, 0);
  assert.equal((await worker(good.clone())).status, 200);
  assert.equal((await worker(good)).status, 401);
  assert.equal(calls, 1);
});
