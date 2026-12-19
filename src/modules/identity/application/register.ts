// Sign-up (spec section 8, IDN-5, IDN-6). The account, its first session and
// five recovery codes are created together or not at all; the codes come back
// once, in readable form, and are stored hashed.
import { checkPassword } from '../domain/password-policy.ts';
import { hashRecoveryCode, newRecoveryCodes } from '../domain/recovery-code.ts';
import { isEmailShaped, normalizeEmail } from '../domain/email.ts';
import type { IdentityContext } from './context.ts';
import { emailInvalid, inviteOnly, passwordInvalid, refused } from './errors.ts';
import { assertNotBlocked, attemptKeys, recordFailure } from './limits.ts';
import { issueSession } from './sessions.ts';

export interface RegisterInput {
  readonly email: string;
  readonly password: string;
  /** The caller's address, for the attempt budget. */
  readonly ip: string;
}

export interface RegisterResult {
  readonly accountId: string;
  readonly email: string;
  /** Shown once. */
  readonly sessionToken: string;
  /** Shown once; only their hashes are kept. */
  readonly recoveryCodes: readonly string[];
}

type Outcome =
  | { readonly kind: 'created'; readonly result: RegisterResult }
  | { readonly kind: 'invite_only' }
  | { readonly kind: 'taken' };

export async function register(ctx: IdentityContext, input: RegisterInput): Promise<RegisterResult> {
  const email = normalizeEmail(input.email);
  if (!isEmailShaped(email)) throw emailInvalid();
  const problem = checkPassword(input.password, email);
  if (problem !== undefined) throw passwordInvalid(problem);

  const keys = attemptKeys(input.ip, email);
  await assertNotBlocked(ctx, keys);

  // The work is done before the address is looked at, so every refusal costs what a success costs.
  const passwordHash = await ctx.hasher.hash(input.password);
  const codes = newRecoveryCodes();
  const codeHashes = await Promise.all(codes.map(hashRecoveryCode));
  const now = ctx.clock.now();

  const outcome = await ctx.store.transaction(async (tx): Promise<Outcome> => {
    if ((await tx.signupMode()) === 'list' && !(await tx.isAllowed(email))) return { kind: 'invite_only' };
    const accountId = ctx.newId();
    if (!(await tx.insertAccount({ id: accountId, email, passwordHash, createdAt: now }))) return { kind: 'taken' };
    await tx.insertRecoveryCodes(
      accountId,
      codeHashes,
      now,
      codes.map(() => ctx.newId()),
    );
    const sessionToken = await issueSession(ctx, tx, accountId);
    return { kind: 'created', result: { accountId, email, sessionToken, recoveryCodes: codes } };
  });

  if (outcome.kind === 'created') return outcome.result;
  // A refused registration is an attempt like a wrong password: it counts.
  await recordFailure(ctx, keys);
  throw outcome.kind === 'invite_only' ? inviteOnly() : refused();
}
