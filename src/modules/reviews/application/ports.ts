// What the review use cases need of a database and of the files (spec 5.2), in the module's own words.
import type { PublishMode, ReviewStatus } from '../domain/review.ts';

export interface ReviewSettings {
  readonly publishMode: PublishMode;
  readonly blockedWords: readonly string[];
  readonly invites: boolean;
}

export interface LinkRecord {
  readonly orderId: string;
  readonly secret: string;
  readonly expiresAt: Date;
  readonly submissions: number;
}

export interface ReviewableLine {
  readonly lineId: string;
  readonly productId: string;
  readonly titleAr: string;
  readonly titleEn: string;
}

export interface OwnReview {
  readonly id: string;
  readonly lineId: string;
  readonly rating: number;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly status: ReviewStatus;
  readonly photos: readonly string[];
}

export interface ReviewRow {
  readonly id: string;
  readonly productId: string;
  readonly productTitleAr: string;
  readonly productTitleEn: string;
  readonly orderNumber: number;
  readonly rating: number;
  readonly title: string;
  readonly body: string;
  readonly author: string;
  readonly status: ReviewStatus;
  readonly reply: string;
  readonly photos: readonly string[];
  readonly createdAt: Date;
}

export interface StoredPhoto {
  readonly mediaId: string;
  readonly src: string;
  readonly owned: boolean;
}

/** An order delivered and not yet invited to review. */
export interface Delivered {
  readonly orderId: string;
  readonly number: number;
  readonly email: string;
  readonly language: 'ar' | 'en';
}

export interface OrderFactsForReview {
  readonly delivered: boolean;
  readonly name: string;
  readonly lines: readonly ReviewableLine[];
}

export interface ReviewsTx {
  settings(): Promise<ReviewSettings>;
  saveSettings(settings: ReviewSettings, at: Date): Promise<void>;
  orderFacts(orderId: string): Promise<OrderFactsForReview | undefined>;
  orderIdOfToken(token: string): Promise<string | undefined>;
  /** The link of the order, its row locked. */
  link(orderId: string): Promise<LinkRecord | undefined>;
  /** Makes the link if the order has none; either way answers the order's link. */
  ensureLink(orderId: string, secret: string, expiresAt: Date, at: Date): Promise<LinkRecord>;
  countSubmission(orderId: string): Promise<void>;
  ownReviews(orderId: string): Promise<readonly OwnReview[]>;
  /** Writes the review of a line, new or again; `photos` undefined keeps the ones it has. */
  saveReview(review: { readonly id: string; readonly orderId: string; readonly lineId: string; readonly productId: string; readonly rating: number; readonly title: string; readonly body: string; readonly author: string; readonly status: ReviewStatus; readonly photos: readonly StoredPhoto[] | undefined; readonly at: Date }): Promise<void>;
  list(filter: { readonly status: ReviewStatus | undefined; readonly limit: number; readonly offset: number }): Promise<{ readonly items: readonly ReviewRow[]; readonly total: number }>;
  setStatus(reviewId: string, status: 'approved' | 'hidden', at: Date): Promise<boolean>;
  /** Clears the words and the photos; the line stays used. */
  remove(reviewId: string, at: Date): Promise<boolean>;
  /** False when the review has a reply already (one only) or does not exist. */
  reply(reviewId: string, text: string, at: Date): Promise<'ok' | 'already' | 'missing'>;
  deliveredToInvite(since: Date, limit: number): Promise<readonly Delivered[]>;
  markInvited(orderId: string, at: Date): Promise<void>;
  purgeQueue(limit: number): Promise<readonly string[]>;
  dequeuePurge(mediaId: string): Promise<void>;
}

export interface ReviewStore {
  readonly id: string;
  readonly subdomain: string;
  readonly nameAr: string;
  readonly nameEn: string;
}

export interface ReviewsRepository {
  inStore<T>(storeId: string, fn: (tx: ReviewsTx) => Promise<T>): Promise<T>;
  /** The store a subdomain names, undefined for none or a deleted one. */
  storeOf(subdomain: string): Promise<ReviewStore | undefined>;
  storeById(storeId: string): Promise<ReviewStore | undefined>;
  /** Stores with an order delivered since `since` that has no link yet, or photo files to purge. */
  storesWithWork(since: Date): Promise<readonly string[]>;
}

/** The files of the reviews' photos: the media module's own upload checks and re-encoding. */
export interface ReviewPhotos {
  keep(storeId: string, file: { readonly filename: string; readonly contentType: string; readonly bytes: Uint8Array }): Promise<StoredPhoto>;
  drop(storeId: string, mediaId: string): Promise<void>;
}

/** The invitation mail. */
export interface ReviewMailer {
  send(mail: { readonly to: string; readonly subject: string; readonly text: string; readonly idempotencyKey: string }): Promise<void>;
}
