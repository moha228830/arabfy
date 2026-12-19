// The sweeper (spec 8, 18): deletes what has expired, so the identity tables do
// not grow without bound. It is a use case for the worker, which will schedule
// it later; nothing calls it yet. It deletes in small batches, each its own
// transaction, so it never holds a long lock on a table every request reads.
//
// What counts as expired is what no rule reads any more:
//  - a session past its idle expiry (a revoked one stays until then);
//  - a stream ticket past its 60 seconds, and every ticket of a session it
//    deletes (a ticket points at its session, so it goes first);
//  - an e-mail confirmation that expired more than an hour ago: the cap of five
//    codes an hour counts the rows of the last hour, so a younger one stays;
//  - an attempt counter whose window is over and that is not blocked now.
// Accounts, recovery codes and the sign-up settings are never deleted.
import { AppError } from '../../../kernel/errors.ts';
import { HOUR_MS } from '../domain/rules.ts';
import type { IdentityContext } from './context.ts';
import type { IdentityTx } from './ports.ts';

export const DEFAULT_SWEEP_BATCH = 1000;

export interface SweepOptions {
  /** The most rows one statement deletes. */
  readonly batchSize?: number;
}

export interface SweepResult {
  readonly sessions: number;
  readonly streamTickets: number;
  readonly emailConfirmations: number;
  readonly authAttempts: number;
}

/** Runs `statement` in a transaction of its own until it deletes less than a full batch; returns the total. */
async function untilDrained(ctx: IdentityContext, batch: number, statement: (tx: IdentityTx, limit: number) => Promise<number>): Promise<number> {
  let total = 0;
  for (;;) {
    const deleted = await ctx.store.transaction((tx) => statement(tx, batch));
    total += deleted;
    if (deleted < batch) return total;
  }
}

export async function sweepExpired(ctx: IdentityContext, options: SweepOptions = {}): Promise<SweepResult> {
  const batch = options.batchSize ?? DEFAULT_SWEEP_BATCH;
  if (!Number.isSafeInteger(batch) || batch < 1) throw new AppError('invalid', 'sweeper.batch_invalid');
  const now = ctx.clock.now();
  const confirmationsBefore = new Date(now.getTime() - HOUR_MS);
  const windowsOverBefore = new Date(now.getTime() - ctx.attempts.windowMs);

  // Tickets before sessions: a ticket points at its session.
  const streamTickets = await untilDrained(ctx, batch, (tx, limit) => tx.sweepStreamTickets(now, limit));
  const sessions = await untilDrained(ctx, batch, (tx, limit) => tx.sweepSessions(now, limit));
  const emailConfirmations = await untilDrained(ctx, batch, (tx, limit) => tx.sweepConfirmations(confirmationsBefore, limit));
  const authAttempts = await untilDrained(ctx, batch, (tx, limit) => tx.sweepAttempts(windowsOverBefore, now, limit));
  return { sessions, streamTickets, emailConfirmations, authAttempts };
}
