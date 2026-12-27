// Sending signed documents to ZATCA (spec 18.9, ZTC-8): within 24 hours of the issue, one at a time per document. A document is CLAIMED for
// a few minutes before it is sent, so two workers never send it together; a network failure or a 5xx waits and tries again with a growing
// pause; ZATCA's own 400 and 303 are final (the document keeps its place in the chain, with ZATCA's messages for the merchant); a 202 keeps its warnings.
import { CLAIM_MS, backoffMs, stateAfter, type Reported } from '../domain/submission.ts';
import type { Context } from './context.ts';
import type { Claimed } from './ports.ts';

const UNAVAILABLE: Reported = { kind: 'unavailable', status: null, messages: [] };

async function sendOne(ctx: Context, storeId: string, claimed: Claimed): Promise<'final' | 'retry'> {
  let reported = UNAVAILABLE;
  try {
    const invoicer = await ctx.invoicers.invoicerFor(storeId, 'settle');
    if (invoicer !== undefined) reported = await invoicer.report({ environment: claimed.environment, uuid: claimed.uuid, hash: claimed.hash, xml: claimed.xml });
  } catch {
    reported = UNAVAILABLE;
  }
  const state = stateAfter(reported.kind) ?? 'pending';
  const at = ctx.clock.now();
  await ctx.repository.inStore(storeId, (tx) => tx.recordAnswer(claimed.id, { state, reported, nextAt: new Date(at.getTime() + backoffMs(claimed.attempts)), at }));
  return state === 'pending' ? 'retry' : 'final';
}

/** The worker's pass: the documents due, store by store, oldest number first. */
export async function reportDue(ctx: Context, limit = 50): Promise<{ readonly sent: number; readonly retried: number; readonly failed: number }> {
  let sent = 0;
  let retried = 0;
  let failed = 0;
  const now = ctx.clock.now();
  for (const storeId of await ctx.repository.storesWithWork('send', now, limit)) {
    try {
      const due = await ctx.repository.inStore(storeId, (tx) => tx.claimDue(now, new Date(now.getTime() + CLAIM_MS), 20));
      for (const claimed of due) {
        if ((await sendOne(ctx, storeId, claimed)) === 'final') sent += 1;
        else retried += 1;
      }
    } catch {
      failed += 1;
    }
  }
  return { sent, retried, failed };
}
