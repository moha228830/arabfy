// What the campaign tests stand on: the review tests' composed program, with customers written straight into the store.
import { randomBytes } from 'node:crypto';
import { startReviews, type ReviewsKit, type Shop } from '../reviews/kit.ts';
import { jobsOf } from '../../src/compose/feature.ts';

export type { Shop };

export const CONTENT = {
  ar: { subject: 'عرض الأسبوع', blocks: [{ type: 'heading', text: 'خصم جديد' }, { type: 'text', text: 'تفضل بزيارتنا' }, { type: 'button', label: 'تسوق', path: '/collections/all' }] },
  en: { subject: 'This week', blocks: [{ type: 'heading', text: 'New offer' }, { type: 'button', label: 'Shop', path: '/' }] },
};

export interface Person {
  readonly consent?: 'yes' | 'no' | 'unknown';
  readonly email?: string;
  readonly language?: 'ar' | 'en';
}

export interface CampaignsKit extends ReviewsKit {
  /** Customers of the store, by default consenting with an address. */
  people(shop: Shop, list: readonly Person[]): Promise<void>;
  create(shop: Shop, content?: unknown): Promise<string>;
  /** One run of the campaign job. */
  runJob(): Promise<void>;
  advance(milliseconds: number): void;
  statuses(campaignId: string): Promise<Record<string, number>>;
}

export async function startCampaigns(): Promise<CampaignsKit> {
  const base = await startReviews();
  let serial = 0;
  return {
    ...base,
    async people(shop, list) {
      const rows = list.map((p) => {
        serial += 1;
        const consent = p.consent ?? 'yes';
        return { phone: `+9665${String(20_000_000 + serial)}`, email: p.email ?? `c${serial}-${randomBytes(3).toString('hex')}@example.com`, language: p.language ?? 'ar', consent };
      });
      await base.query(
        `INSERT INTO customers (store_id, phone, name, email, language, marketing_consent, marketing_consent_at, marketing_consent_source, created_at, updated_at)
         SELECT $1, x.phone, 'c', x.email, x.language, x.consent, CASE WHEN x.consent = 'unknown' THEN NULL ELSE now() END, CASE WHEN x.consent = 'unknown' THEN NULL ELSE 'merchant' END, now(), now()
           FROM jsonb_to_recordset($2::jsonb) AS x(phone text, email text, language text, consent text)`,
        [shop.storeId, JSON.stringify(rows)],
      );
    },
    create: async (shop, content = CONTENT) => (await base.m27b.campaigns.create(shop.owner, { name: 'حملة', content })).id,
    async runJob() {
      await jobsOf(base.m27b.features).find((j) => j.name === 'campaign_sends')?.run();
    },
    advance: (ms) => base.pages.rig.clock.advance(ms),
    async statuses(campaignId) {
      const rows = await base.query<{ status: string; n: string }>('SELECT status, count(*)::text AS n FROM campaign_recipients WHERE campaign_id = $1 GROUP BY status', [campaignId]);
      return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
    },
  };
}
