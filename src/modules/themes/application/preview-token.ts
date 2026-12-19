// Preview tokens (spec 4.2, 11.4): a merchant sees a draft at
// <token>--<store>.<stores domain>. The token is 20 random hex characters,
// valid two hours, bound to one store and one version, and kept only as a
// SHA-256 hash. An expired token, or one that belongs to another store, is the
// same as one that never existed.
import { createHash, randomBytes } from 'node:crypto';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { LIMITS } from '../domain/contract.ts';

export interface PreviewTokenRecord {
  readonly id: string;
  readonly tokenHash: string;
  readonly versionId: string;
  readonly createdAt: Date;
  readonly expiresAt: Date;
}

export interface PreviewTokenStore {
  /** False when the store has no such version (nothing is stored then). */
  insert(storeId: string, record: PreviewTokenRecord): Promise<boolean>;
  /** The version a live token points at, in this store only. */
  findVersionId(storeId: string, tokenHash: string, now: Date): Promise<string | undefined>;
}

export interface PreviewTokenDeps {
  readonly store: PreviewTokenStore;
  readonly clock?: Clock;
  readonly random?: (size: number) => Uint8Array;
  readonly newId?: () => string;
}

export interface CreatedPreviewToken {
  /** Shown once, in the preview address; never stored. */
  readonly token: string;
  readonly expiresAt: Date;
}

export interface PreviewTokens {
  create(input: { readonly storeId: string; readonly versionId: string }): Promise<CreatedPreviewToken>;
  resolve(input: { readonly storeId: string; readonly token: string }): Promise<string | undefined>;
}

const TOKEN_PATTERN = /^[0-9a-f]{20}$/;
const TOKEN_BYTES = 10;

export function hashPreviewToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function createPreviewTokens(deps: PreviewTokenDeps): PreviewTokens {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? randomBytes;
  const makeId = deps.newId ?? newId;

  return {
    async create({ storeId, versionId }) {
      const token = Buffer.from(random(TOKEN_BYTES)).toString('hex');
      const createdAt = clock.now();
      const expiresAt = new Date(createdAt.getTime() + LIMITS.previewTokenTtlMs);
      const stored = await deps.store.insert(storeId, {
        id: makeId(),
        tokenHash: hashPreviewToken(token),
        versionId,
        createdAt,
        expiresAt,
      });
      if (!stored) throw new AppError('not_found', 'themes.version_not_found');
      return { token, expiresAt };
    },

    async resolve({ storeId, token }) {
      if (!TOKEN_PATTERN.test(token)) return undefined;
      return deps.store.findVersionId(storeId, hashPreviewToken(token), clock.now());
    },
  };
}
