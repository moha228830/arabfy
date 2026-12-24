// Store secrets in the database (spec 18.1, SEC-16; table store_secrets, migration 0047): a payment or shipping
// credential a merchant gives the platform. Only the sealed envelope reaches the table; the keys stay in the
// environment. Rows are isolated by store like every tenant table, and the envelope is bound to its store and name.
import { sql } from 'kysely';
import type { Database } from '../db/index.ts';
import { envelopeKeyId, openSecret, sealSecret } from './envelope.ts';
import type { Keyring } from './keyring.ts';

export interface SecretStore {
  /** Seals the value with the active key and keeps it, replacing any earlier value of that name. */
  put(storeId: string, name: string, plaintext: string): Promise<void>;
  /** The value, or undefined when none is kept under that name. Throws when the row cannot be opened. */
  get(storeId: string, name: string): Promise<string | undefined>;
  remove(storeId: string, name: string): Promise<void>;
}

export function createSecretStore(input: { readonly db: Pick<Database, 'withStore'>; readonly keyring: Keyring }): SecretStore {
  const { db, keyring } = input;
  return {
    async put(storeId, name, plaintext) {
      const envelope = sealSecret(keyring, { scope: storeId, name }, plaintext);
      await db.withStore(storeId, (tx) =>
        sql`INSERT INTO store_secrets (store_id, name, key_id, envelope) VALUES (${storeId}::uuid, ${name}, ${envelopeKeyId(envelope)}, ${envelope})
            ON CONFLICT (store_id, name) DO UPDATE SET key_id = EXCLUDED.key_id, envelope = EXCLUDED.envelope, updated_at = now()`.execute(tx),
      );
    },
    async get(storeId, name) {
      const found = await db.withStore(storeId, (tx) => sql<{ envelope: string }>`SELECT envelope FROM store_secrets WHERE store_id = ${storeId}::uuid AND name = ${name}`.execute(tx));
      const envelope = found.rows[0]?.envelope;
      return envelope === undefined ? undefined : openSecret(keyring, { scope: storeId, name }, envelope);
    },
    async remove(storeId, name) {
      await db.withStore(storeId, (tx) => sql`DELETE FROM store_secrets WHERE store_id = ${storeId}::uuid AND name = ${name}`.execute(tx));
    },
  };
}
