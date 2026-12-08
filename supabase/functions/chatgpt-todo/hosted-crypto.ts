import {
  decodeDirectBytes, encodeDirectBytes, openDirectWithRevisionKey, sealDirectWithRecipient,
  type DirectEnvelope, type RecordContext,
} from "./direct-crypto.ts";

export type HostedContext = RecordContext & { epoch: string; generation: string };
export type HostedWrapper = {
  format: 1;
  keyVersion: string;
  envelopeDigest: string;
  wrappedKey: string;
};
export type HostedRecipient = { keyVersion: string; fingerprint: string };
export type HostedUnwrap = (version: string, ciphertext: Uint8Array<ArrayBuffer>) => Promise<Uint8Array>;

const encoder = new TextEncoder();
const domain = encoder.encode("JNH1");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const versionPath = /^projects\/[a-z0-9-]+\/locations\/[a-z0-9-]+\/keyRings\/[\w-]+\/cryptoKeys\/[\w-]+\/cryptoKeyVersions\/[1-9][0-9]*$/;
const rsa = { name: "RSA-OAEP", hash: "SHA-256" };

function validVersion(version: string) {
  return versionPath.test(version) || /^cloudflare\/jnotes-hosted\/[a-z0-9-]+\/versions\/[1-9][0-9]*$/.test(version);
}


function equal(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) diff |= left[index] ^ right[index];
  return diff === 0;
}

async function sha256(value: Uint8Array<ArrayBuffer>) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", value));
}

export async function importHostedRecipient(
  spki: string, descriptor: HostedRecipient, trustedVersions: ReadonlyMap<string, string>,
) {
  const bytes = decodeDirectBytes(spki);
  const expected = trustedVersions.get(descriptor.keyVersion);
  if (!validVersion(descriptor.keyVersion) || expected === undefined || expected !== descriptor.fingerprint ||
      encodeDirectBytes(await sha256(bytes)) !== expected) throw Error("Invalid JNotes hosted recipient");
  const key = await crypto.subtle.importKey("spki", bytes, rsa, false, ["encrypt"]);
  const algorithm = key.algorithm as RsaHashedKeyAlgorithm;
  if (algorithm.modulusLength !== 3072 || !equal(algorithm.publicExponent, Uint8Array.of(1, 0, 1)))
    throw Error("Invalid JNotes hosted recipient");
  return { key, keyVersion: descriptor.keyVersion };
}

export async function hostedEnvelopeDigest(context: HostedContext, envelope: DirectEnvelope) {
  if (envelope.protocol_version !== 2 || envelope.algorithm !== "X25519-HKDF-SHA256-A256GCM" ||
      envelope.key_id !== context.keyId || "source" in envelope || Object.keys(envelope).length !== 6 ||
      decodeDirectBytes(envelope.ephemeral_key).length !== 32 || decodeDirectBytes(envelope.nonce).length !== 12 ||
      envelope.ciphertext_with_tag.length > 2_800_000 || decodeDirectBytes(envelope.ciphertext_with_tag).length < 16)
    throw Error("Invalid JNotes hosted envelope");
  return encodeDirectBytes(await sha256(encoder.encode(JSON.stringify([envelope.protocol_version, envelope.algorithm,
    envelope.key_id, envelope.ephemeral_key, envelope.nonce, envelope.ciphertext_with_tag]))));
}

export function hostedContextBytes(context: HostedContext, keyVersion: string, envelopeDigest: string) {
  const { deployment, owner, epoch, keyId, id, revision, generation, deleted } = context;
  if (deleted !== false || !uuid.test(deployment) || ![owner, epoch, keyId, id, generation].every((value) => uuid.test(value)) ||
      !Number.isSafeInteger(revision) || revision <= 0 || !validVersion(keyVersion) ||
      decodeDirectBytes(envelopeDigest).length !== 32) throw Error("Invalid JNotes hosted context");
  return encoder.encode(JSON.stringify(["jnotes.hosted.head", 1, deployment, owner, "personal", epoch,
    keyId, id, revision, generation, keyVersion, envelopeDigest]));
}

export async function sealHosted(
  vaultPublicKey: string, context: HostedContext, payload: unknown,
  recipient: Awaited<ReturnType<typeof importHostedRecipient>>,
) {
  const { key, keyVersion } = recipient;
  const prepared = await sealDirectWithRecipient(vaultPublicKey, context, payload, async (envelope, revisionKey) => {
    const envelopeDigest = await hostedEnvelopeDigest(context, envelope);
    const digest = await sha256(hostedContextBytes(context, keyVersion, envelopeDigest));
    const input = new Uint8Array(68);
    input.set(domain);
    input.set(digest, 4);
    input.set(revisionKey, 36);
    try {
      const wrappedKey = await crypto.subtle.encrypt(rsa, key, input);
      return { format: 1, keyVersion, envelopeDigest, wrappedKey: encodeDirectBytes(new Uint8Array(wrappedKey)) } satisfies HostedWrapper;
    } finally {
      input.fill(0);
    }
  });
  return { envelope: prepared.envelope, wrapper: prepared.recipient };
}

async function validateWrappedKey(
  context: HostedContext, wrapper: HostedWrapper, allowedVersions: ReadonlySet<string>, unwrap: HostedUnwrap,
) {
  const { format, keyVersion, envelopeDigest, wrappedKey } = wrapper;
  if (format !== 1 || !allowedVersions.has(keyVersion)) throw Error("Invalid JNotes hosted wrapper");
  const digest = await sha256(hostedContextBytes(context, keyVersion, envelopeDigest));
  const ciphertext = decodeDirectBytes(wrappedKey);
  if (ciphertext.length !== 384) throw Error("Invalid JNotes hosted wrapper");
  const input = await unwrap(keyVersion, ciphertext);
  if (input.length !== 68 || !equal(input.subarray(0, 4), domain) || !equal(input.subarray(4, 36), digest)) {
    input.fill(0);
    throw Error("Invalid JNotes hosted wrapper");
  }
  return input;
}

export async function rewrapHosted(
  context: HostedContext, wrapper: HostedWrapper, allowedVersions: ReadonlySet<string>, unwrap: HostedUnwrap,
  recipient: Awaited<ReturnType<typeof importHostedRecipient>>,
) {
  const input = await validateWrappedKey(context, wrapper, allowedVersions, unwrap);
  try {
    const digest = await sha256(hostedContextBytes(context, recipient.keyVersion, wrapper.envelopeDigest));
    input.set(digest, 4);
    const wrapped = await crypto.subtle.encrypt(rsa, recipient.key, new Uint8Array(input));
    return encodeDirectBytes(new Uint8Array(wrapped));
  } finally { input.fill(0); }
}

// Use the runtime's X25519 validation to reject low-order sender points even
// when the hosted recipient already has the AES key from a wrapping operation.
let validationKey: Promise<CryptoKeyPair> | undefined;
async function checkSender(value: string) {
  const sender = await crypto.subtle.importKey("raw", decodeDirectBytes(value), "X25519", false, []);
  validationKey ??= crypto.subtle.generateKey("X25519", false, ["deriveBits"]) as Promise<CryptoKeyPair>;
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "X25519", public: sender },
    (await validationKey).privateKey, 256));
  shared.fill(0);
}

export async function openHosted(
  context: HostedContext, envelope: DirectEnvelope, wrapper: HostedWrapper,
  allowedVersions: ReadonlySet<string>, unwrap: HostedUnwrap,
): Promise<unknown> {
  if (wrapper.envelopeDigest !== await hostedEnvelopeDigest(context, envelope)) throw Error("Invalid JNotes hosted wrapper");
  await checkSender(envelope.ephemeral_key);
  const input = await validateWrappedKey(context, wrapper, allowedVersions, unwrap);
  try {
    const bytes = new Uint8Array(input.subarray(36));
    try {
      const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["decrypt"]);
      return await openDirectWithRevisionKey(key, context, envelope);
    } finally { bytes.fill(0); }
  } finally { input.fill(0); }
}
