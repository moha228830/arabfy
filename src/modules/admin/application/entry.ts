// An admin's entry into a merchant's store (spec 13.5, UI-9). It is an explicit act with a written
// reason, behind a code of the second step that is NEW (newer than the one that signed the admin
// in, and than any used before), and it lasts 30 minutes, never longer, and is never renewed.
// It is recorded twice, in the store's own audit log (which the merchant reads) and in the entry
// table. While it lasts, the admin holds the platform admin's reading scopes in THAT store through a
// bearer token that only the merchant panel takes, and writes nothing.
import type { Actor, Principal } from '../../../kernel/actor.ts';
import { PLATFORM_ADMIN_STORE_SCOPES } from '../../../kernel/permissions.ts';
import type { StoreSummary } from '../../stores/index.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { SessionAuthenticator, StoreActorResolver } from '../../../kernel/http/auth.ts';
import { ENTRY_MS, ENTRY_TOKEN_PREFIX, REASON_MAX, REASON_MIN } from '../domain/rules.ts';
import { hashSecret, newToken } from '../domain/secrets.ts';
import { acceptStep } from '../domain/totp.ts';
import { knownStoreId, requireAdmin, type AdminContext } from './context.ts';
import { mfaRefused } from './sign-in.ts';

export interface EntryInput {
  readonly reason: string;
  /** A code of the authenticator app that was not used before. */
  readonly code: string;
}

export interface Entry {
  readonly id: string;
  readonly storeId: string;
  /** The bearer token the merchant panel is given; shown once. */
  readonly token: string;
  readonly startedAt: Date;
  readonly expiresAt: Date;
}

export interface EntryView {
  readonly id: string;
  readonly storeId: string;
  readonly reason: string;
  readonly startedAt: Date;
  readonly expiresAt: Date;
  readonly endedAt: Date | undefined;
}


export async function enterStore(ctx: AdminContext, principal: Principal | undefined, storeIdText: string, input: EntryInput): Promise<Entry> {
  const admin = await requireAdmin(ctx, principal);
  const storeId = knownStoreId(storeIdText);
  const reason = input.reason.trim();
  if (Array.from(reason).length < REASON_MIN || Array.from(reason).length > REASON_MAX) throw new AppError('invalid', 'admin.reason_required');
  if (input.code.trim() === '') throw new AppError('invalid', 'admin.mfa_required');
  const now = ctx.clock.now();

  // The store must exist and the admin must be allowed to see it (a deleted store is gone).
  const found = await ctx.reader.storeDetail(storeId);
  if (found === undefined || found.status === 'deleted') throw new AppError('not_found', 'store.not_found');

  // The check: the code must match a step NEWER than any accepted so far. A code seen at sign-in, or
  // used for an earlier entry, is refused, so it is a check made now and not a leftover of the sign-in.
  const accepted = await ctx.store.transaction(async (tx) => {
    const mfa = await tx.mfa(admin.id);
    if (mfa?.confirmedAt === undefined) return false;
    const step = acceptStep(mfa.secret, input.code, now);
    return step !== undefined && (await tx.takeStep(admin.id, step));
  });
  if (!accepted) throw mfaRefused();

  // One entry at a time: a new one ends the admin's earlier ones, wherever they are.
  for (const live of await ctx.entries.liveEntriesOf(admin.id, now)) {
    await ctx.entries.inStore(live.storeId, async (tx) => {
      if (await tx.endEntry(live.id, now)) {
        await tx.audit({ id: ctx.newId(), adminAccountId: admin.id, action: 'admin.entry.ended', entryId: live.id, details: { by: 'new_entry' }, at: now });
      }
    });
  }

  const token = `${ENTRY_TOKEN_PREFIX}${newToken(ctx.random)}`;
  const entry = { id: ctx.newId(), adminAccountId: admin.id, reason, tokenHash: hashSecret(token), startedAt: now, expiresAt: new Date(now.getTime() + ENTRY_MS) };
  await ctx.entries.inStore(storeId, async (tx) => {
    await tx.insertEntry(entry);
    await tx.audit({
      id: ctx.newId(),
      adminAccountId: admin.id,
      action: 'admin.entry.started',
      entryId: entry.id,
      details: { reason, expiresAt: entry.expiresAt.toISOString() },
      at: now,
    });
  });
  return { id: entry.id, storeId, token, startedAt: now, expiresAt: entry.expiresAt };
}

/** The admin leaves before the 30 minutes are up. */
export async function leaveStore(ctx: AdminContext, principal: Principal | undefined, storeIdText: string): Promise<void> {
  const admin = await requireAdmin(ctx, principal);
  const storeId = knownStoreId(storeIdText);
  const now = ctx.clock.now();
  await ctx.entries.inStore(storeId, async (tx) => {
    const live = await tx.liveEntry(admin.id, now);
    if (live === undefined) return;
    await tx.endEntry(live.id, now);
    await tx.audit({ id: ctx.newId(), adminAccountId: admin.id, action: 'admin.entry.ended', entryId: live.id, details: { by: 'admin' }, at: now });
  });
}

/** An entry as the merchant panel needs it: the store too, drawn as the admin is in it (reading only), so the panel opens it. */
export interface CurrentEntry extends Omit<EntryView, 'reason' | 'endedAt'> {
  readonly store: StoreSummary;
}

/**
 * For the banner of the merchant panel: the entry the bearer principal is inside, or undefined for
 * everyone else. The principal came from the entry token, so this reads the one live entry of that admin.
 * It names the store, because the panel lists "my stores" and an admin has none of his own.
 */
export async function currentEntry(ctx: AdminContext, principal: Principal | undefined): Promise<CurrentEntry | undefined> {
  if (principal?.kind !== 'platform_admin') return undefined;
  const live = await ctx.entries.liveEntriesOf(principal.id, ctx.clock.now());
  const first = live[0];
  if (first === undefined) return undefined;
  const found = await ctx.reader.storeDetail(first.storeId);
  if (found === undefined) return undefined;
  const store: StoreSummary = {
    id: found.id,
    name: found.name,
    subdomain: found.subdomain,
    status: found.status,
    starred: false,
    paused: found.pausedAt !== undefined,
    currency: found.currency,
    locale: found.locale,
    role: 'platform_admin',
    scopes: [...PLATFORM_ADMIN_STORE_SCOPES].toSorted((a, b) => a.localeCompare(b)),
    createdAt: found.createdAt,
  };
  return { id: first.id, storeId: first.storeId, startedAt: first.startedAt, expiresAt: first.expiresAt, store };
}

/** The admin leaves with the entry token the panel holds (the admin's own session is on another host): ends that entry. */
export async function leaveEntry(ctx: AdminContext, principal: Principal | undefined): Promise<void> {
  const admin = await requireAdmin(ctx, principal);
  const now = ctx.clock.now();
  for (const live of await ctx.entries.liveEntriesOf(admin.id, now)) {
    await ctx.entries.inStore(live.storeId, async (tx) => {
      if (await tx.endEntry(live.id, now)) {
        await tx.audit({ id: ctx.newId(), adminAccountId: admin.id, action: 'admin.entry.ended', entryId: live.id, details: { by: 'admin' }, at: now });
      }
    });
  }
}

/** What the merchant reads in their own log: every entry into their store, newest first. Owners only. */
export async function accessLog(ctx: AdminContext, principal: Principal | undefined, storeIdText: string): Promise<readonly Omit<EntryView, 'storeId'>[]> {
  if (principal === undefined) throw new AppError('unauthenticated', 'principal.missing');
  const storeId = knownStoreId(storeIdText);
  const actor = await ctx.stores.actorIn(principal, storeId);
  if (actor?.kind !== 'owner') throw new AppError('not_found', 'store.not_found');
  const rows = await ctx.entries.inStore(storeId, (tx) => tx.entries());
  return rows.map((row) => ({ id: row.id, reason: row.reason, startedAt: row.startedAt, expiresAt: row.expiresAt, endedAt: row.endedAt }));
}

/** The bearer authenticator of the merchant panel, taught the entry token (the rest is the inner one's). */
export function entryAuthenticator(ctx: AdminContext, inner: SessionAuthenticator): SessionAuthenticator {
  return {
    async authenticate(bearerToken) {
      if (!bearerToken.startsWith(ENTRY_TOKEN_PREFIX)) return inner.authenticate(bearerToken);
      const live = await ctx.entries.byTokenHash(hashSecret(bearerToken), ctx.clock.now());
      if (live === undefined) return undefined;
      // The flag is asked again: an admin taken off the list is out of the store at once.
      return ctx.identity.platformAdminOf(live.adminAccountId);
    },
  };
}

/** The actor resolver of the merchant surface: a platform admin is in a store only inside a live entry into THAT store. */
export function entryActors(ctx: AdminContext, inner: StoreActorResolver): StoreActorResolver {
  return {
    async actorIn(principal, storeId): Promise<Actor | undefined> {
      if (principal.kind !== 'platform_admin') return inner.actorIn(principal, storeId);
      const id = storeId.toLowerCase();
      const live = await ctx.entries.liveEntriesOf(principal.id, ctx.clock.now());
      if (!live.some((entry) => entry.storeId === id)) return undefined;
      return inner.actorIn(principal, storeId);
    },
  };
}
