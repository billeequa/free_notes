type Ciphertext = {
  nonce: string;
  ciphertext_with_tag: string;
};

export type LegacyEnvelope = Ciphertext & { protocol_version: 1; algorithm: "A256GCM"; key_id: string };
export type DirectBase = Ciphertext & {
  protocol_version: 2;
  algorithm: "X25519-HKDF-SHA256-A256GCM";
  key_id: string;
  ephemeral_key: string;
};
export type Source = { id: string; revision: number; deleted: boolean; envelope: LegacyEnvelope | DirectBase };
export type DirectEnvelope = DirectBase & { source?: Source };
export type RecordContext = { deployment: string; owner: string; keyId: string; id: string; revision: number; deleted: boolean };

const text = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const x25519 = { name: "X25519" };
const pkcs8Prefix = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20];

export function encodeDirectBytes(bytes: Uint8Array) {
  let string = "";
  for (let index = 0; index < bytes.length; index += 8192) string += String.fromCharCode(...bytes.subarray(index, index + 8192));
  return btoa(string);
}

function decodeBytes(value: string) {
  const bytes = Uint8Array.from(atob(value), (character) => character.charCodeAt(0));
  if (encodeDirectBytes(bytes) !== value) throw Error("Invalid encrypted record encoding");
  return bytes;
}

export async function importDirectPrivateKey(seed: Uint8Array) {
  if (seed.length !== 32) throw Error("Invalid JNotes write key");
  const bytes = Uint8Array.from([...pkcs8Prefix, ...seed]);
  try {
    return await crypto.subtle.importKey("pkcs8", bytes, x25519, false, ["deriveBits"]);
  } finally {
    bytes.fill(0);
  }
}

function importPublic(bytes: Uint8Array) {
  if (bytes.length !== 32) throw Error("Invalid JNotes public key");
  return crypto.subtle.importKey("raw", new Uint8Array(bytes), x25519, false, []);
}

async function sharedKey(privateKey: CryptoKey, publicKey: CryptoKey) {
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ ...x25519, public: publicKey }, privateKey, 256));
  try {
    const hkdf = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
    return await crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32),
      info: text.encode("jnotes.v1/chatgpt-write/envelope") }, hkdf, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } finally {
    secret.fill(0);
  }
}

function additionalData(context: RecordContext, source?: Source) {
  return text.encode(JSON.stringify(["jnotes.direct", 2, context.deployment, context.owner, context.keyId,
    context.id, context.revision, context.deleted, source?.id ?? null, source?.revision ?? null, source?.deleted ?? null]));
}

export async function sealDirect(publicKey: string, context: RecordContext, content: unknown, source?: Source): Promise<DirectEnvelope> {
  const recipient = await importPublic(decodeBytes(publicKey));
  const ephemeral = await crypto.subtle.generateKey(x25519, false, ["deriveBits"]) as CryptoKeyPair;
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: additionalData(context, source) },
    await sharedKey(ephemeral.privateKey, recipient), text.encode(JSON.stringify(content)));
  return { protocol_version: 2, algorithm: "X25519-HKDF-SHA256-A256GCM", key_id: context.keyId,
    nonce: encodeDirectBytes(nonce), ciphertext_with_tag: encodeDirectBytes(new Uint8Array(ciphertext)),
    ephemeral_key: encodeDirectBytes(new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey))),
    ...(source && { source }),
  };
}

export async function openDirect(privateKey: CryptoKey, context: RecordContext, envelope: DirectEnvelope): Promise<unknown> {
  const nonce = decodeBytes(envelope.nonce);
  const ciphertext = decodeBytes(envelope.ciphertext_with_tag);
  if (envelope.algorithm !== "X25519-HKDF-SHA256-A256GCM" || envelope.key_id !== context.keyId || nonce.length !== 12 || ciphertext.length < 16)
    throw Error("Invalid JNotes direct record");
  const sender = await importPublic(decodeBytes(envelope.ephemeral_key));
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: additionalData(context, envelope.source) },
    await sharedKey(privateKey, sender), ciphertext);
  return JSON.parse(decoder.decode(plain));
}
