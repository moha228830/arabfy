// The closed-beta allow-list and the sign-up mode (spec section 8): only a
// platform admin may touch them. The Principal says "platform_admin", and the
// database is asked again: a stale or forged principal gets nothing.
import { requirePrincipal, type Principal } from '../../../kernel/actor.ts';
import { isEmailShaped, normalizeEmail } from '../domain/email.ts';
import type { SignupMode } from '../domain/rules.ts';
import type { IdentityContext } from './context.ts';
import { adminOnly, emailInvalid } from './errors.ts';
import type { IdentityTx } from './ports.ts';

async function requireAdmin(tx: IdentityTx, principal: Principal | undefined): Promise<string> {
  const who = requirePrincipal(principal);
  if (who.kind !== 'platform_admin') throw adminOnly();
  const account = await tx.accountById(who.id);
  if (account === undefined || !account.isPlatformAdmin) throw adminOnly();
  return account.id;
}

function allowedAddress(email: string): string {
  const normal = normalizeEmail(email);
  if (!isEmailShaped(normal)) throw emailInvalid();
  return normal;
}

export async function addAllowedEmail(ctx: IdentityContext, principal: Principal | undefined, email: string): Promise<void> {
  const normal = allowedAddress(email);
  const now = ctx.clock.now();
  await ctx.store.transaction(async (tx) => {
    const adminId = await requireAdmin(tx, principal);
    await tx.addAllowed(normal, adminId, now);
  });
}

export async function removeAllowedEmail(ctx: IdentityContext, principal: Principal | undefined, email: string): Promise<void> {
  const normal = allowedAddress(email);
  await ctx.store.transaction(async (tx) => {
    await requireAdmin(tx, principal);
    await tx.removeAllowed(normal);
  });
}

export function listAllowedEmails(ctx: IdentityContext, principal: Principal | undefined): Promise<string[]> {
  return ctx.store.transaction(async (tx) => {
    await requireAdmin(tx, principal);
    return tx.listAllowed();
  });
}

export function signupMode(ctx: IdentityContext, principal: Principal | undefined): Promise<SignupMode> {
  return ctx.store.transaction(async (tx) => {
    await requireAdmin(tx, principal);
    return tx.signupMode();
  });
}

export async function setSignupMode(ctx: IdentityContext, principal: Principal | undefined, mode: SignupMode): Promise<void> {
  const now = ctx.clock.now();
  await ctx.store.transaction(async (tx) => {
    await requireAdmin(tx, principal);
    await tx.setSignupMode(mode, now);
  });
}
