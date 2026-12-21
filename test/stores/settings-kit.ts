// Small helpers of the store settings tests: an actor with chosen scopes, and a media row of a store.
import { randomBytes, randomUUID } from 'node:crypto';
import type { Actor, Scope } from '../../src/kernel/actor.ts';
import type { TestDatabase } from '../support/test-database.ts';

export function actorWith(storeId: string, scopes: readonly Scope[]): Actor {
  return { kind: 'staff', id: randomUUID(), storeId, scopes: new Set(scopes) };
}

/** A row of the store's media library, as the media module would keep it (the bytes are not needed). */
export async function createMediaRow(td: TestDatabase, storeId: string, contentType: string): Promise<string> {
  const id = randomUUID();
  const sha = randomBytes(32).toString('hex');
  const kind = contentType === 'font/woff2' ? 'font' : 'image';
  await td.admin.query(
    'INSERT INTO media_objects (store_id, id, kind, content_type, byte_size, width, height, sha256, storage_key, created_at) VALUES ($1, $2, $3, $4, 100, $5, $6, $7, $8, now())',
    [storeId, id, kind, contentType, kind === 'image' ? 64 : null, kind === 'image' ? 64 : null, sha, `${storeId}/${sha}`],
  );
  return id;
}
