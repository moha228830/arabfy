// What the visit counting needs from the database (spec 18.11). Implemented in infra/.
import type { Device } from '../domain/agents.ts';
import type { PageType } from '../domain/hit.ts';
import type { Grain, TrafficReport } from '../domain/report.ts';
import type { Source } from '../domain/sources.ts';

/** One page view, ready to be written. */
export interface ViewHit {
  readonly at: Date;
  readonly visitor: Buffer;
  /** The id a new session takes; an open session keeps its own. */
  readonly newSessionId: string;
  readonly page: PageType;
  readonly subjectId: string | undefined;
  readonly source: Source;
  readonly utmSource: string;
  readonly utmMedium: string;
  readonly utmCampaign: string;
  readonly device: Device;
}

export interface CommerceEvent {
  readonly at: Date;
  readonly visitor: Buffer;
  /** The hash the cart is kept by (never the token). */
  readonly cartTokenHash: string;
  readonly kind: 'cart_add' | 'checkout';
  readonly variantId: string | undefined;
  readonly device: Device;
}

export interface TrafficWriter {
  /** The day's salt, made once however many ask. */
  salt(storeId: string, day: string, make: () => Buffer): Promise<Buffer>;
  /** Records a page view: the visitor's session (kept, or a new one) and one appended hit, in one statement. */
  view(storeId: string, hit: ViewHit): Promise<void>;
  /** Ties the cart to the visitor's session if it has none, and appends the event to the cart's session. Nothing when there is neither. */
  commerce(storeId: string, event: CommerceEvent): Promise<void>;
}

export interface TrafficMaintenance {
  /** Partitions, old data and old salts. */
  maintain(at: Date): Promise<number>;
  /** One window of hits into sessions and hourly numbers; -1 when there is nothing new. */
  rollup(at: Date): Promise<number>;
}

export interface ReportQuery {
  /** Days in the store's own time, both included, `2030-01-31`. */
  readonly from: string;
  readonly to: string;
  readonly grain: Grain;
}

export interface TrafficReader {
  read(storeId: string, zoneOf: (currency: string) => string, query: (timeZone: string) => ReportQuery): Promise<TrafficReport>;
}
