// Key rotation (spec 18.1, SEC-16): re-seals every row whose key id is not the active one, a batch at a time, each batch
// in its own short transaction on the row's own store. Reads never wait: the old key stays in the list and still opens
// what it sealed, and a row is replaced in one UPDATE. Safe to run again and beside a second run: a batch locks its rows
// (FOR UPDATE SKIP LOCKED), and a row already on the active key is not listed. A row sealed by a key not in the list
// stops the run, naming the row and the key id, never a value.
import { sql } from 'kysely';
import type { Database } from '../db/index.ts';
import { envelopeKeyId, openSecret, sealSecret } from './envelope.ts';
import type { Keyring } from './keyring.ts';

const DEFAULT_BATCH = 100;

export interface RotationReport {
  readonly rotated: number;
}

interface Stale {
  readonly name: string;
  readonly envelope: string;
}

export async function rotateSecrets(input: { readonly db: Pick<Database, 'withStore' | 'withPlatform'>; readonly keyring: Keyring; readonly batchSize?: number }): Promise<RotationReport> {
  const { db, keyring } = input;
  const batch = input.batchSize ?? DEFAULT_BATCH;
  const staleStores = () =>
    db.withPlatform(async (tx) => (await sql<{ store_id: string }>`SELECT DISTINCT store_id FROM store_secrets WHERE key_id <> ${keyring.activeId}`.execute(tx)).rows.map((r) => r.store_id));

  async function rotateBatch(storeId: string): Promise<number> {
    return db.withStore(storeId, async (tx) => {
      const rows = (
        await sql<Stale>`SELECT name, envelope FROM store_secrets WHERE store_id = ${storeId}::uuid AND key_id <> ${keyring.activeId}
                         ORDER BY name LIMIT ${batch} FOR UPDATE SKIP LOCKED`.execute(tx)
      ).rows;
      for (const row of rows) {
        const owner = { scope: storeId, name: row.name };
        const keyId = envelopeKeyId(row.envelope);
        if (!keyring.has(keyId)) throw new Error(`cannot rotate secret "${row.name}" of store ${storeId}: its key "${keyId}" is not in the list`);
        const envelope = sealSecret(keyring, owner, openSecret(keyring, owner, row.envelope));
        await sql`UPDATE store_secrets SET key_id = ${envelopeKeyId(envelope)}, envelope = ${envelope}, updated_at = now() WHERE store_id = ${storeId}::uuid AND name = ${row.name}`.execute(tx);
      }
      return rows.length;
    });
  }

  let rotated = 0;
  for (let stores = await staleStores(); stores.length > 0; stores = await staleStores()) {
    let movedThisPass = 0;
    for (const storeId of stores) movedThisPass += await rotateBatch(storeId);
    // Nothing moved though rows are stale: they are locked by another run, which will finish them.
    if (movedThisPass === 0) break;
    rotated += movedThisPass;
  }
  return { rotated };
}
