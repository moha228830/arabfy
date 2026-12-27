// The API keys of a store (spec 18.12): the owner makes, lists and revokes them, and a key turns into its actor.
import { requireScope, withImpliedReads, type Actor, type Scope } from '../../../kernel/actor.ts';
import type { Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { KEY_SCOPES } from '../../../kernel/permissions.ts';
import { matchesHash, newToken, publicIdOf } from '../domain/keys.ts';
import type { KeyRepository, KeyRow } from './ports.ts';

export const MAX_KEYS = 50;
const NAME_MAX = 60;
/** `last_used_at` is written at most this often per key. */
const TOUCH_EVERY_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export interface KeyView {
  readonly id: string;
  readonly name: string;
  readonly publicId: string;
  readonly scopes: readonly Scope[];
  readonly createdAt: string;
  readonly expiresAt: string | null;
  readonly revokedAt: string | null;
  readonly lastUsedAt: string | null;
}

export interface CreateKeyInput {
  readonly name: string;
  readonly scopes: readonly string[];
  readonly expiresAt?: Date | undefined;
}

export interface ApiKeyService {
  list(actor: Actor): Promise<{ readonly keys: readonly KeyView[] }>;
  /** The token is in this answer and nowhere else. */
  create(actor: Actor, input: CreateKeyInput): Promise<{ readonly key: KeyView; readonly token: string }>;
  revoke(actor: Actor, keyId: string): Promise<void>;
  /** The key's actor, or undefined (401). */
  authenticate(token: string): Promise<Actor | undefined>;
}

export interface ApiKeyDeps {
  readonly repository: KeyRepository;
  readonly clock: Clock;
  readonly newId: () => string;
  /** The status of a store: a closed or deleted store's keys do nothing. */
  readonly storeStatus: (storeId: string) => Promise<string | undefined>;
}

/** The owner's alone: `write_staff` is a scope no staff group and no key holds. */
export function requireOwner(actor: Actor): Actor {
  return requireScope(actor, actor.storeId, 'write_staff');
}

function view(row: KeyRow): KeyView {
  return {
    id: row.id,
    name: row.name,
    publicId: row.publicId,
    scopes: row.scopes,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  };
}

function scopesOf(names: readonly string[]): readonly Scope[] {
  const scopes: Scope[] = [];
  for (const name of names) {
    const scope = [...KEY_SCOPES].find((s) => s === name);
    if (scope === undefined) throw new AppError('invalid', 'api_key.scope_not_allowed', { details: { scope: name.slice(0, 40) } });
    scopes.push(scope);
  }
  if (scopes.length === 0) throw new AppError('invalid', 'api_key.scopes_required');
  return [...withImpliedReads(scopes)].toSorted();
}

export function createApiKeyService(deps: ApiKeyDeps): ApiKeyService {
  const { repository, clock } = deps;
  return {
    async list(actor) {
      const owner = requireOwner(actor);
      return { keys: (await repository.list(owner.storeId)).map(view) };
    },

    async create(actor, input) {
      const owner = requireOwner(actor);
      const name = input.name.trim();
      if (name === '' || name.length > NAME_MAX) throw new AppError('invalid', 'api_key.name_invalid');
      const scopes = scopesOf(input.scopes);
      const now = clock.now();
      if (input.expiresAt !== undefined && input.expiresAt <= now) throw new AppError('invalid', 'api_key.expiry_past');
      const live = (await repository.list(owner.storeId)).filter((k) => k.revokedAt === undefined);
      if (live.length >= MAX_KEYS) throw new AppError('conflict', 'api_key.too_many', { details: { max: MAX_KEYS } });
      const made = newToken();
      const row = { id: deps.newId(), publicId: made.publicId, hash: made.hash, name, scopes, createdBy: owner.id, createdAt: now, expiresAt: input.expiresAt };
      await repository.insert(owner.storeId, row);
      return { key: view({ ...row, storeId: owner.storeId, revokedAt: undefined, lastUsedAt: undefined }), token: made.token };
    },

    async revoke(actor, keyId) {
      const owner = requireOwner(actor);
      if (!UUID.test(keyId) || !(await repository.revoke(owner.storeId, keyId, clock.now()))) throw new AppError('not_found', 'api_key.not_found');
    },

    async authenticate(token) {
      const publicId = publicIdOf(token);
      if (publicId === undefined) return undefined;
      // Every request reads the row, so a revoke acts on the next request.
      const row = await repository.findByPublicId(publicId);
      if (row === undefined || !matchesHash(token, row.hash)) return undefined;
      const now = clock.now();
      if (row.revokedAt !== undefined || (row.expiresAt !== undefined && row.expiresAt <= now)) return undefined;
      const status = await deps.storeStatus(row.storeId);
      if (status === undefined || status === 'closed' || status === 'deleted') return undefined;
      if (row.lastUsedAt === undefined || now.getTime() - row.lastUsedAt.getTime() >= TOUCH_EVERY_MS) {
        await repository.touch(row.storeId, row.id, now, new Date(now.getTime() - TOUCH_EVERY_MS));
      }
      return { kind: 'api_key', id: row.id, storeId: row.storeId, scopes: new Set(row.scopes) };
    },
  };
}
