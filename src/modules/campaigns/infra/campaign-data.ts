import type { RawBuilder } from 'kysely';
import type { RecordMarketingConsent } from '../../customers/index.ts';
import type { Tx } from '../../../kernel/db/index.ts';

/** What the database knows of a segment and of media addresses lives in other modules: the composition root supplies it. */
export interface CampaignData {
  /** The condition of a segment over the customer `c` and its orders' totals `s` (with `statsJoin`), or undefined for none. */
  segmentCondition(tx: Tx, storeId: string, segmentId: string): Promise<RawBuilder<unknown> | undefined>;
  readonly statsJoin: RawBuilder<unknown>;
  readonly recordMarketingConsent: RecordMarketingConsent<Tx>;
  mediaSrc(storeId: string, object: { readonly id: string; readonly contentType: string }): string;
  money(amountMinor: string, currency: string, language: 'ar' | 'en'): string;
}
