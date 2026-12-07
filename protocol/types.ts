import type { DirectEnvelope } from "../supabase/functions/chatgpt-todo/direct-crypto";

export { newPayload, validatePayload, type Kind, type Payload } from "../supabase/functions/chatgpt-todo/record-payload";

export interface Envelope {
  protocol_version: 1;
  key_id: string;
  algorithm: "A256GCM";
  nonce: string;
  ciphertext_with_tag: string;
}
export interface Bootstrap {
  protocol_version: number;
  deployment_id: string;
  kdf_salt: string;
  memory_kib: number;
  iterations: number;
  parallelism: number;
}
export interface Vault {
  key_id: string;
  password_envelope: Envelope;
  recovery_envelope: Envelope;
  staged_envelope: Envelope | null;
  transition_id: string | null;
  epoch: string;
  high_water: number;
}
export interface Remote {
  id: string;
  revision: number;
  seq: number;
  envelope: Envelope | DirectEnvelope;
  deleted: boolean;
}
export type AAD = [
  string,
  number,
  string,
  string,
  string,
  string,
  number,
  boolean,
];
export const recordAAD = (
  deployment: string,
  owner: string,
  key: string,
  id: string,
  revision: number,
  deleted: boolean,
): AAD => ["jnotes.record", 1, deployment, owner, key, id, revision, deleted];
export const vaultAAD = (
  deployment: string,
  owner: string,
  key: string,
  purpose: string,
): AAD => ["jnotes.vault", 1, deployment, owner, key, purpose, 0, false];
