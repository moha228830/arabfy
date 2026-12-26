// The one entry for what an outside party tells us (spec 18.4, APP-6). `receive` checks the sender's signature (the app does,
// reading its own kind of notification) and the age of what it says, writes it ONCE and returns; nothing else happens
// before the answer. `runDue` is the worker's half: it takes what was written and does the work, again after a wait when it
// fails, and gives up with a line in the activity log after eight tries.
import { AppError } from '../../../kernel/errors.ts';
import { finishesOldWork } from '../domain/lifecycle.ts';
import { adapterOf, runtimeOf, type AppsContext } from './context.ts';
import type { RawInbound } from './ports.ts';

/** How old a notification may be: providers retry for hours, never for days. */
export const MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** How far ahead of our clock a notification may say it was made. */
export const MAX_AHEAD_MS = 10 * 60 * 1000;
export const MAX_ATTEMPTS = 8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const SYSTEM = { kind: 'worker', id: 'apps' } as const;

export interface InboundInput extends RawInbound {
  readonly storeId: string;
  readonly appId: string;
}

export async function receiveInbound(ctx: AppsContext, input: InboundInput): Promise<void> {
  const manifest = ctx.manifest(input.appId);
  if (manifest === undefined || !UUID.test(input.storeId)) throw new AppError('not_found', 'apps.not_found');
  const adapter = adapterOf(ctx, manifest);
  const record = await ctx.repository.inStore(input.storeId, async (tx) => (await tx.installs()).find((i) => i.appId === manifest.id));
  // An app that is not there, or was removed, hears nothing; a paused one still hears about what it started.
  if (record === undefined || !finishesOldWork(record.state)) throw new AppError('not_found', 'apps.not_found');
  const runtime = await runtimeOf(ctx, input.storeId, manifest, record);
  let message;
  try {
    message = await adapter.read(manifest, runtime, { body: input.body, headers: input.headers, query: input.query });
  } catch (error) {
    // Whatever the app's reason (a bad signature, a body it cannot read), the sender gets one answer and no detail.
    throw new AppError('invalid', 'apps.notification_rejected', { cause: error });
  }
  if (message === undefined) return;
  const now = ctx.clock.now().getTime();
  if (message.occurredAt !== undefined && (now - message.occurredAt.getTime() > MAX_AGE_MS || message.occurredAt.getTime() - now > MAX_AHEAD_MS)) {
    throw new AppError('invalid', 'apps.notification_stale');
  }
  const at = ctx.clock.now();
  await ctx.repository.inStore(input.storeId, (tx) => tx.recordInbound({ id: ctx.newId(), appId: manifest.id, kind: manifest.kind, eventKey: message.eventKey, payload: message.payload, receivedAt: at }));
}

/** One pass of the worker: the notifications that are due. Returns how many it finished (done or given up). */
export async function runDueInbound(ctx: AppsContext, limit = 20): Promise<number> {
  const due = await ctx.repository.dueInbound(ctx.clock.now(), limit);
  let finished = 0;
  for (const row of due) {
    const claimed = await ctx.repository.inStore(row.storeId, (tx) => tx.claimInbound(row.id, ctx.clock.now()));
    if (claimed === undefined) continue;
    const manifest = ctx.manifest(claimed.appId);
    try {
      if (manifest === undefined) throw new AppError('internal', 'apps.not_found');
      await adapterOf(ctx, manifest).apply(row.storeId, manifest, claimed.payload);
      await ctx.repository.inStore(row.storeId, (tx) => tx.finishInbound(row.id, 'done', '', ctx.clock.now()));
      finished += 1;
    } catch (error) {
      // Only a code is kept: a message may carry what the provider sent.
      const code = error instanceof AppError ? error.code : error instanceof Error ? error.name : 'error';
      if (claimed.attempts >= MAX_ATTEMPTS) {
        const at = ctx.clock.now();
        await ctx.repository.inStore(row.storeId, async (tx) => {
          await tx.finishInbound(row.id, 'failed', code.slice(0, 200), at);
          await tx.audit(SYSTEM, { action: 'app.notification_failed', entityId: row.id, details: { app: claimed.appId, attempts: claimed.attempts } }, at);
        });
        finished += 1;
      }
    }
  }
  return finished;
}
