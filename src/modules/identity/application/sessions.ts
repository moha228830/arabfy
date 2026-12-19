// Sessions: random bearer tokens kept by the page (spec section 8). Only the
// SHA-256 of a token is stored. A session lives 30 days idle: every use moves
// its expiry forward.
import type { Principal } from '../../../kernel/actor.ts';
import type { SessionAuthenticator } from '../../../kernel/http/auth.ts';
import { SESSION_IDLE_MS } from '../domain/rules.ts';
import { hashSecret, looksLikeToken, newToken } from '../domain/secrets.ts';
import type { IdentityContext } from './context.ts';
import type { IdentityTx, LiveSession } from './ports.ts';

/** Creates a session for the account inside the caller's transaction; returns the token, shown once. */
export async function issueSession(ctx: IdentityContext, tx: IdentityTx, accountId: string): Promise<string> {
  const now = ctx.clock.now();
  const token = newToken(ctx.random);
  await tx.insertSession({
    id: ctx.newId(),
    accountId,
    tokenHash: hashSecret(token),
    createdAt: now,
    expiresAt: new Date(now.getTime() + SESSION_IDLE_MS),
  });
  return token;
}

/**
 * Who a merchant-surface session is: always an account, even when the account
 * holds the platform-admin flag, so an admin who owns a store can manage it.
 * The platform_admin Principal comes from the admin host alone (platformAdminOf).
 */
export function principalOf(session: Pick<LiveSession, 'accountId'>): Principal {
  return { kind: 'account', id: session.accountId };
}

type SessionDeps = Pick<IdentityContext, 'store' | 'clock'>;

/** The live session behind a token, refreshed by being used; undefined for anything else. */
export async function useSession(deps: SessionDeps, token: string): Promise<LiveSession | undefined> {
  // Only a string shaped like a token is worth a database round trip.
  if (!looksLikeToken(token)) return undefined;
  const now = deps.clock.now();
  return deps.store.transaction((tx) => tx.touchSession(hashSecret(token), now, new Date(now.getTime() + SESSION_IDLE_MS)));
}

export function createSessionAuthenticator(deps: SessionDeps): SessionAuthenticator {
  return {
    async authenticate(bearerToken) {
      const session = await useSession(deps, bearerToken);
      return session === undefined ? undefined : principalOf(session);
    },
  };
}

/** Ends one session. Never fails: signing out must look like it worked even for a token already dead. */
export async function logout(ctx: IdentityContext, token: string): Promise<void> {
  if (!looksLikeToken(token)) return;
  const now = ctx.clock.now();
  await ctx.store.transaction((tx) => tx.revokeSession(hashSecret(token), now));
}
