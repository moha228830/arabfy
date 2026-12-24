// Secrets that belong to no store (spec 8: an admin's second-step secret). The envelope is the same as a store's; what it
// is bound to is `platform` and `<kind>:<id>` (for example `admin_mfa:<account id>`), so a value moved to another
// account, or to another kind of secret, does not open.
import { openSecret, sealSecret, type SecretOwner } from './envelope.ts';
import type { Keyring } from './keyring.ts';

const ownerOf = (kind: string, id: string): SecretOwner => ({ scope: 'platform', name: `${kind}:${id}` });

export function sealPlatformSecret(keyring: Keyring, kind: string, id: string, plaintext: string): string {
  return sealSecret(keyring, ownerOf(kind, id), plaintext);
}

export function openPlatformSecret(keyring: Keyring, kind: string, id: string, envelope: string): string {
  return openSecret(keyring, ownerOf(kind, id), envelope);
}
