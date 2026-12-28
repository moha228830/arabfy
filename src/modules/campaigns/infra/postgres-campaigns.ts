// CampaignsRepository on Postgres through the kernel's withStore (the app role, row level security on); the job's list of
// stores is read as the platform.
import { sql } from 'kysely';
import type { Database, Tx } from '../../../kernel/db/index.ts';
import type { CampaignsRepository, CampaignStore } from '../application/ports.ts';
import type { CampaignData } from './campaign-data.ts';
import { campaignsTx } from './campaigns-sql.ts';


async function profileOf(tx: Tx, storeId: string): Promise<CampaignStore | undefined> {
  const r = await sql<{ name_ar: string; name_en: string; subdomain: string }>`SELECT p.name_ar, p.name_en, s.subdomain FROM current_store() s JOIN store_profile p ON p.store_id = s.id WHERE s.id = ${storeId}`.execute(tx);
  const row = r.rows[0];
  return row === undefined ? undefined : { id: storeId, subdomain: row.subdomain, nameAr: row.name_ar, nameEn: row.name_en };
}

export type { CampaignData } from './campaign-data.ts';

export function createPostgresCampaigns(db: Database, data: CampaignData): CampaignsRepository {
  return {
    inStore: (storeId, fn) => db.withStore(storeId, (tx) => fn(campaignsTx(tx, storeId, data))),
    storeById: (storeId) => db.withStore(storeId, (tx) => profileOf(tx, storeId)),
    async storeOf(subdomain) {
      const store = await db.resolveStore(subdomain);
      return store === undefined || store.status === 'deleted' ? undefined : db.withStore(store.id, (tx) => profileOf(tx, store.id));
    },
    async storesWithWork(at) {
      const found = await db.withPlatform((tx) => sql<{ store_id: string }>`SELECT DISTINCT store_id FROM campaigns WHERE status = 'sending' OR (status = 'scheduled' AND scheduled_at <= ${at})`.execute(tx));
      return found.rows.map((r) => r.store_id);
    },
  };
}
