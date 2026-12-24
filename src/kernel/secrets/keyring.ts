// The keys that seal store secrets (spec 18.1, SEC-16): kept in the environment, outside the database, as a list
// `id:base64` of 32-byte AES-256 keys and the id of the one that seals new values. The others stay in the list only to
// open what an older key sealed, so a rotation can run while the program serves. Errors name an id or a position, never
// any part of a key.
const KEY_BYTES = 32;
const ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export interface Keyring {
  /** The id of the key that seals new values. */
  readonly activeId: string;
  has(id: string): boolean;
  /** The key of an id; throws for an id not in the list. */
  keyOf(id: string): Buffer;
}

function invalid(reason: string): Error {
  return new Error(`invalid secrets keys: ${reason}`);
}

export function parseKeyring(keys: string, activeId: string): Keyring {
  const byId = new Map<string, Buffer>();
  const entries = keys.split(',').map((entry) => entry.trim()).filter((entry) => entry !== '');
  if (entries.length === 0) throw invalid('the list is empty');
  entries.forEach((entry, position) => {
    const at = entry.indexOf(':');
    const id = at === -1 ? '' : entry.slice(0, at);
    if (!ID.test(id)) throw invalid(`entry ${String(position + 1)} has no valid id (lowercase letters, digits, - and _, up to 32)`);
    if (byId.has(id)) throw invalid(`the id "${id}" appears twice`);
    const key = Buffer.from(entry.slice(at + 1), 'base64');
    if (key.length !== KEY_BYTES) throw invalid(`the key "${id}" is not ${String(KEY_BYTES)} bytes`);
    byId.set(id, key);
  });
  if (!byId.has(activeId)) throw invalid(`the active id "${activeId}" is not in the list`);
  return {
    activeId,
    has: (id) => byId.has(id),
    keyOf(id) {
      const key = byId.get(id);
      if (key === undefined) throw new Error(`no secrets key with id "${id}"`);
      return key;
    },
  };
}
