// What the page needs to know about the signed-in account (nobel's /api/me).
import { requirePrincipal, type Principal } from '../../../kernel/actor.ts';
import type { IdentityContext } from './context.ts';
import { sessionInvalid } from './errors.ts';

export interface AccountView {
  readonly accountId: string;
  readonly email: string;
  readonly emailConfirmed: boolean;
  readonly isPlatformAdmin: boolean;
  readonly createdAt: Date;
}

export async function me(ctx: IdentityContext, principal: Principal | undefined): Promise<AccountView> {
  const who = requirePrincipal(principal);
  const account = await ctx.store.transaction((tx) => tx.accountById(who.id));
  if (account === undefined) throw sessionInvalid();
  return {
    accountId: account.id,
    email: account.email,
    emailConfirmed: account.emailConfirmedAt !== undefined,
    isPlatformAdmin: account.isPlatformAdmin,
    createdAt: account.createdAt,
  };
}
