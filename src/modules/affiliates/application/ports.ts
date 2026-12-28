import type { AffiliateSettings, AffiliateView, Payout } from '../domain/types.ts';

export interface Who {
  readonly kind: string;
  readonly id: string;
}

export interface OrderFacts {
  readonly affiliateId: string;
  readonly orderId: string;
  readonly orderNumber: number;
  readonly placedAt: Date;
  readonly currency: string;
  readonly keptMinor: bigint;
  readonly ratePercent: string;
  readonly selfReferral: boolean;
  readonly ended: boolean;
  readonly completedAt: Date | null;
  readonly paidMinor: bigint;
}

export interface AffiliateInput {
  readonly name: string;
  readonly phone: string;
  readonly email: string;
  readonly code: string;
  readonly ratePercent: string;
  readonly enabled: boolean;
}

export interface AffiliateTx {
  currency(): Promise<string>;
  settings(): Promise<AffiliateSettings | undefined>;
  saveSettings(settings: AffiliateSettings, at: Date): Promise<void>;
  affiliates(): Promise<readonly AffiliateView[]>;
  affiliate(id: string, lock?: boolean): Promise<AffiliateView | undefined>;
  insert(id: string, input: AffiliateInput, at: Date): Promise<void>;
  update(id: string, input: AffiliateInput): Promise<void>;
  codeTaken(code: string, except: string | undefined): Promise<boolean>;
  /** Erases what is the affiliate's own and takes the page link back. */
  erase(id: string, at: Date): Promise<void>;
  setPageToken(id: string, hash: string | null): Promise<void>;
  orders(affiliateId: string | undefined): Promise<readonly OrderFacts[]>;
  clicks(affiliateId: string | undefined): Promise<ReadonlyMap<string, number>>;
  payouts(affiliateId: string): Promise<readonly Payout[]>;
  insertPayout(payout: Payout & { readonly affiliateId: string; readonly by: string; readonly at: Date }, lines: readonly { readonly orderId: string; readonly amountMinor: bigint }[]): Promise<void>;
  store(): Promise<{ readonly name: string; readonly subdomain: string }>;
  audit(action: string, entityId: string, who: Who, at: Date): Promise<void>;
}

export interface AffiliateRepository {
  inStore<T>(storeId: string, fn: (tx: AffiliateTx) => Promise<T>): Promise<T>;
  /** The store and affiliate of a page token's hash (platform role: ids only). */
  ofPageToken(hash: string): Promise<{ readonly storeId: string; readonly affiliateId: string } | undefined>;
  /** A visit that came through a link: counted, and the affiliate's cookie life; undefined when the code names no active affiliate. */
  visit(storeId: string, code: string, count: boolean, at: Date): Promise<{ readonly cookieDays: number } | undefined>;
  /** Remembers the affiliate of the cart named by its token hash. */
  /** `seenAt` is when the link was followed: past the store's cookie life it attributes nothing. */
  attachCart(storeId: string, cartTokenHash: string, code: string, seenAt: Date, at: Date): Promise<void>;
}
