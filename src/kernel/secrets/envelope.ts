// One sealed secret as text: `v1:<key id>:<iv>:<ciphertext and tag>` (base64url), AES-256-GCM (spec 18.1, SEC-16).
// The key id travels with the value so several keys can be live during a rotation. The IV is 96 random bits, new for
// every value. The additional authenticated data is the owner (scope and secret name), so a row copied to another
// store or renamed fails to open instead of opening for the wrong owner.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { Keyring } from './keyring.ts';

const VERSION = 'v1';
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Whose secret it is: a store id, or `platform` for what belongs to no store, and the name of the secret within it. */
export interface SecretOwner {
  readonly scope: string;
  readonly name: string;
}

const aadOf = (owner: SecretOwner): Buffer => Buffer.from(`arabfy-secret/${VERSION}\0${owner.scope}\0${owner.name}`, 'utf8');

export function sealSecret(keyring: Keyring, owner: SecretOwner, plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', keyring.keyOf(keyring.activeId), iv);
  cipher.setAAD(aadOf(owner));
  const sealed = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return [VERSION, keyring.activeId, iv.toString('base64url'), sealed.toString('base64url')].join(':');
}

/** The id of the key that sealed an envelope. */
export function envelopeKeyId(envelope: string): string {
  const [version, keyId] = envelope.split(':');
  if (version !== VERSION || keyId === undefined || keyId === '') throw new Error('not a sealed secret');
  return keyId;
}

export function openSecret(keyring: Keyring, owner: SecretOwner, envelope: string): string {
  const parts = envelope.split(':');
  const [, , ivText, sealedText] = parts;
  const keyId = envelopeKeyId(envelope);
  if (parts.length !== 4 || ivText === undefined || sealedText === undefined) throw new Error('not a sealed secret');
  const iv = Buffer.from(ivText, 'base64url');
  const sealed = Buffer.from(sealedText, 'base64url');
  if (iv.length !== IV_BYTES || sealed.length < TAG_BYTES) throw new Error('not a sealed secret');
  const decipher = createDecipheriv('aes-256-gcm', keyring.keyOf(keyId), iv);
  decipher.setAAD(aadOf(owner));
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  try {
    return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]).toString('utf8');
  } catch {
    throw new Error(`a secret could not be opened with key "${keyId}": wrong key, wrong owner, or altered`);
  }
}
