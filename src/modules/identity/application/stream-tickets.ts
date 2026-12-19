// Stream tickets (spec section 8, IDN-8): the live-stream link used to carry
// the session token. It carries one of these instead: random, spendable once,
// good for 60 seconds, and tied to the session by id so it dies with it.
import type { Principal } from '../../../kernel/actor.ts';
import { STREAM_TICKET_MS } from '../domain/rules.ts';
import { hashSecret, looksLikeToken, newToken } from '../domain/secrets.ts';
import type { IdentityContext } from './context.ts';
import { sessionInvalid } from './errors.ts';
import { principalOf, useSession } from './sessions.ts';

export interface StreamTicket {
  /** Shown once, in the link. */
  readonly ticket: string;
  readonly expiresAt: Date;
}

/** For the session making the call. A dead or unknown token is unauthenticated. */
export async function issueStreamTicket(ctx: IdentityContext, sessionToken: string): Promise<StreamTicket> {
  const session = await useSession(ctx, sessionToken);
  if (session === undefined) throw sessionInvalid();
  const now = ctx.clock.now();
  const ticket = newToken(ctx.random);
  const expiresAt = new Date(now.getTime() + STREAM_TICKET_MS);
  await ctx.store.transaction((tx) =>
    tx.insertStreamTicket({
      id: ctx.newId(),
      sessionId: session.sessionId,
      ticketHash: hashSecret(ticket),
      createdAt: now,
      expiresAt,
    }),
  );
  return { ticket, expiresAt };
}

/** Spends the ticket and says who it was for; undefined if it is unknown, used, expired, or its session is gone. */
export async function redeemStreamTicket(ctx: IdentityContext, ticket: string): Promise<Principal | undefined> {
  if (!looksLikeToken(ticket)) return undefined;
  const now = ctx.clock.now();
  const session = await ctx.store.transaction((tx) => tx.redeemStreamTicket(hashSecret(ticket), now));
  return session === undefined ? undefined : principalOf(session);
}
