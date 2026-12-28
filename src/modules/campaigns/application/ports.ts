// What the campaign use cases need of a database and of the mail (spec 5.2), in the module's own words.
import type { CampaignStatus, Content, Language } from '../domain/campaign.ts';
import type { ProductCard } from '../domain/render.ts';

export interface Campaign {
  readonly id: string;
  readonly name: string;
  readonly segmentId: string | null;
  readonly content: Content;
  readonly status: CampaignStatus;
  readonly scheduledAt: Date | null;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
  readonly createdAt: Date;
}

export interface CampaignResults {
  readonly recipients: number;
  readonly sent: number;
  readonly failed: number;
  readonly unsubscribed: number;
  /** Visits that carried the campaign's UTM. */
  readonly clicks: number;
  readonly orders: number;
  readonly revenueMinor: string;
  readonly currency: string;
}

export interface CampaignStore {
  readonly id: string;
  readonly subdomain: string;
  readonly nameAr: string;
  readonly nameEn: string;
}

export interface Claimed {
  readonly recipientId: string;
  readonly campaignId: string;
  readonly email: string;
  readonly language: Language;
  readonly token: string;
  readonly attempts: number;
  readonly content: Content;
}

/** The facts a mail is written with: the pictures and the product cards a version names. */
export interface MailFacts {
  readonly images: ReadonlyMap<string, string>;
  readonly products: ReadonlyMap<string, ProductCard>;
}

export interface CampaignsTx {
  list(): Promise<readonly Campaign[]>;
  find(campaignId: string): Promise<Campaign | undefined>;
  insert(campaign: { readonly id: string; readonly name: string; readonly segmentId: string | null; readonly content: Content; readonly at: Date }): Promise<void>;
  update(campaignId: string, patch: { readonly name: string; readonly segmentId: string | null; readonly content: Content; readonly at: Date }): Promise<boolean>;
  remove(campaignId: string): Promise<boolean>;
  segmentExists(segmentId: string): Promise<boolean>;
  /** Moves the campaign to `to` when it is in one of `from`; false otherwise. */
  move(campaignId: string, from: readonly CampaignStatus[], to: CampaignStatus, fields: { readonly at: Date; readonly scheduledAt?: Date | undefined }): Promise<boolean>;
  due(at: Date): Promise<readonly { readonly id: string; readonly segmentId: string | null }[]>;
  /** One row per customer who said yes and has an address, in the segment when one is given. */
  addRecipients(campaignId: string, segmentId: string | null, token: () => string, at: Date): Promise<number>;
  audienceSize(segmentId: string | null): Promise<number>;
  results(campaignId: string): Promise<CampaignResults>;
  /** Claims up to `allowance` due rows of sending campaigns, under the store's lock; rows that no longer consent are marked. */
  claim(at: Date, limits: { readonly perMinute: number; readonly perDay: number }): Promise<readonly Claimed[]>;
  failStale(before: Date): Promise<number>;
  sent(recipientId: string, at: Date): Promise<void>;
  retry(recipientId: string, nextAt: Date, reason: string): Promise<void>;
  failed(recipientId: string, reason: string): Promise<void>;
  finishDone(at: Date): Promise<void>;
  mailFacts(mediaIds: readonly string[], productIds: readonly string[], language: Language): Promise<MailFacts>;
  /** Sets the customer of the token to «no» (source unsubscribe) and drops what is waiting for them; false for an unknown token. */
  unsubscribe(token: string, at: Date): Promise<boolean>;
}

export interface CampaignsRepository {
  inStore<T>(storeId: string, fn: (tx: CampaignsTx) => Promise<T>): Promise<T>;
  storeById(storeId: string): Promise<CampaignStore | undefined>;
  storeOf(subdomain: string): Promise<CampaignStore | undefined>;
  storesWithWork(at: Date): Promise<readonly string[]>;
}

export interface CampaignMail {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
  readonly headers: Readonly<Record<string, string>>;
}

export interface CampaignMailer {
  send(mail: CampaignMail): Promise<void>;
  /** Whether a failed send is known not to have taken the mail. */
  notTaken(error: unknown): boolean;
}
