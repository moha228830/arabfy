// The platform_admin Principal (spec 8). It never comes from a merchant session:
// on /api and /v1 every session is an ordinary account, so an admin who owns a
// store manages it as its owner. The admin host (m7) signs an admin in with its
// own cookie session and asks this lookup, per request, who that account is NOW:
// a demoted admin is an account again on the very next call.
import type { Principal } from '../../../kernel/actor.ts';
import type { IdentityContext } from './context.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Whether the account's address is proved. For the stores module's port; false for anything unknown. */
export async function isEmailConfirmed(ctx: IdentityContext, accountId: string): Promise<boolean> {
  if (!UUID.test(accountId)) return false;
  const account = await ctx.store.transaction((tx) => tx.accountById(accountId.toLowerCase()));
  return account?.emailConfirmedAt !== undefined;
}

export async function platformAdminOf(ctx: IdentityContext, accountId: string): Promise<Principal | undefined> {
  // Anything that is not an id never reaches the database.
  if (!UUID.test(accountId)) return undefined;
  const account = await ctx.store.transaction((tx) => tx.accountById(accountId.toLowerCase()));
  return account?.isPlatformAdmin === true ? { kind: 'platform_admin', id: account.id } : undefined;
}

/** The addresses of these accounts (the staff screen names its members by them); an id that is not an account is left out. */
export async function emailsOf(ctx: IdentityContext, accountIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
  const wanted = [...new Set(accountIds.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
  return ctx.store.transaction(async (tx) => {
    const found = new Map<string, string>();
    for (const id of wanted) {
      const account = await tx.accountById(id);
      if (account !== undefined) found.set(account.id, account.email);
    }
    return found;
  });
}
