// What «ابدأ مع سنونو», «اطلب موقعك» and the error reports are given.
import type { Principal } from '../../../kernel/actor.ts';
import type { MediaService } from '../../media/index.ts';
import type { StarterSummary, Starters } from '../../themes/index.ts';
import type { CompatDeps } from './deps.ts';

export type StarterTheme = StarterSummary;
/** The themes module's contract: the list of ready themes, and applying one to a new store. */
export type StarterCatalog = Pick<Starters, 'list' | 'applyStarter'>;

/** One start recorded per account and operation id: the one that stands is the first. */
export interface StartOperations {
  claim(accountId: string, operationId: string, storeId: string, at: Date): Promise<string>;
  find(accountId: string, operationId: string): Promise<string | undefined>;
}

export type UploadKind = 'logo' | 'voice';

export interface StoredUpload {
  readonly id: string;
  readonly mediaType: string;
}

export interface ServiceRequestRow {
  readonly id: string;
  readonly kind: string;
  readonly status: 'pending' | 'replied' | 'closed';
  readonly accountId: string | undefined;
  /** Who asked, as a short hash: the key of the repeat check, never an address. */
  readonly source: string;
  readonly name: string | undefined;
  readonly phone: string;
  readonly need: string;
  readonly logo: StoredUpload | undefined;
  readonly voice: StoredUpload | undefined;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface NewUpload {
  readonly id: string;
  readonly kind: UploadKind;
  readonly mediaType: string;
  readonly bytes: Uint8Array;
  readonly accountId: string | undefined;
  readonly source: string;
  readonly at: Date;
}

export interface ServiceRequestStore {
  insert(row: ServiceRequestRow): Promise<void>;
  /** The same request from the same source since `since`: a second click, not a second customer. */
  findRepeat(source: string, kind: string, phone: string, need: string, since: Date): Promise<ServiceRequestRow | undefined>;
  /** One account's own requests, newest first. */
  listForAccount(accountId: string): Promise<readonly ServiceRequestRow[]>;
  putUpload(upload: NewUpload): Promise<void>;
  /** An upload of this id and kind that no request has taken yet. */
  findFreeUpload(id: string, kind: UploadKind): Promise<StoredUpload | undefined>;
}

/** Counts hits per key in a window: undefined while under the limit, else the seconds to wait. */
export interface HitCounter {
  hit(key: string, limit: number, windowMs: number): number | undefined;
}

export interface StartDeps {
  readonly starters: StarterCatalog;
  /** The platform font list a starter accepts (`STARTER_FONTS`). */
  readonly fonts: { readonly ar: readonly string[]; readonly en: readonly string[] };
  readonly media: Pick<MediaService, 'upload'>;
  readonly operations: StartOperations;
  readonly requests: ServiceRequestStore;
  readonly hits: HitCounter;
  readonly authenticator: { authenticate(token: string): Promise<Principal | undefined> };
  /** Keeps a source's hash from being a lookup table of addresses. */
  readonly sourceSalt: string;
  readonly newId: () => string;
}

export type StartContext = CompatDeps & StartDeps;
