// The worker that sends (spec 14). Mail rows are written by the consumer; this sends the ones that are
// due and writes down what happened. At least once: a crash after the mail service took a mail and before
// the row says so sends it again, and the key lets a provider that supports it drop the repeat. A failure
// moves the retry time out and, after enough of them, stops (the row is `dead` and waits for a person); it
// never reaches the order that caused it.
//
// No provider call inside a transaction (spec 18.1, SCL-15), so a store's turn is three steps: one transaction takes the
// due mail and holds it (it is not due again for a while, so a second worker finds it taken); the mail is sent with no
// transaction open; a second transaction writes down how each went.
import { runInTrace } from '../../../kernel/request-scope.ts';
import type { NotificationsContext } from './context.ts';
import type { DueMail } from './ports.ts';
import { renderMail } from '../domain/templates.ts';
import { awaitsConfirmation } from '../../orders/index.ts';

export const MAX_MAIL_ATTEMPTS = 8;
const BATCH = 25;
const STORES_PER_RUN = 200;
/** How long a taken mail waits before another worker may take it: longer than the sending of a batch ever takes. */
export const MAIL_HOLD_MS = 10 * 60_000;

/** One minute after the first failure, doubling, an hour at most. */
export function mailBackoff(failures: number): number {
  return Math.min(60_000 * 2 ** (failures - 1), 3_600_000);
}

export interface SendSummary {
  readonly sent: number;
  readonly failed: number;
  readonly dead: number;
  readonly skipped: number;
}

function errorCode(error: unknown): string {
  return (error instanceof Error ? error.name : 'mail_error').slice(0, 60);
}

type Sent = { readonly mail: DueMail; readonly ok: true } | { readonly mail: DueMail; readonly ok: false; readonly error: unknown };

/** Takes the store's due mail and drops the reminders that are no longer true. */
async function takeStore(ctx: NotificationsContext, storeId: string, now: Date): Promise<{ readonly toSend: DueMail[]; readonly skipped: number }> {
  return ctx.db.withStore(storeId, async (tx) => {
    const toSend: DueMail[] = [];
    let skipped = 0;
    for (const mail of await ctx.repository.claimDue(tx, now, BATCH, new Date(now.getTime() + MAIL_HOLD_MS))) {
      // A reminder is true only while the order still waits: one queued while the mail service was down is
      // dropped when the merchant has answered meanwhile (NTF-3).
      if (mail.kind === 'reminder_1h' || mail.kind === 'reminder_12h') {
        const order = await ctx.sources.order(tx, mail.entityId);
        if (order === undefined || !awaitsConfirmation(order.status)) {
          await ctx.repository.markSkipped(tx, mail.id);
          skipped += 1;
          continue;
        }
      }
      toSend.push(mail);
    }
    return { toSend, skipped };
  });
}

async function sendAll(ctx: NotificationsContext, mails: readonly DueMail[]): Promise<Sent[]> {
  const results: Sent[] = [];
  for (const mail of mails) {
    const { subject, text } = renderMail(mail.kind, mail.locale, mail.params);
    try {
      // The provider call and its log line carry the trace id of the request that caused this mail.
      await runInTrace(mail.traceId, () => ctx.mailer.send({ to: mail.to, subject, text, locale: mail.locale, kind: mail.kind, idempotencyKey: mail.idempotencyKey }));
      results.push({ mail, ok: true });
    } catch (error) {
      results.push({ mail, ok: false, error });
    }
  }
  return results;
}

async function recordStore(ctx: NotificationsContext, storeId: string, results: readonly Sent[], now: Date): Promise<Omit<SendSummary, 'skipped'>> {
  return ctx.db.withStore(storeId, async (tx) => {
    let sent = 0;
    let failed = 0;
    let dead = 0;
    for (const result of results) {
      const { mail } = result;
      if (result.ok) {
        await ctx.repository.markSent(tx, mail.id, ctx.clock.now());
        sent += 1;
        continue;
      }
      const attempts = mail.attempts + 1;
      const isDead = attempts >= MAX_MAIL_ATTEMPTS;
      await ctx.repository.markFailed(tx, mail.id, { attempts, next: new Date(now.getTime() + mailBackoff(attempts)), dead: isDead, code: errorCode(result.error) });
      if (isDead) {
        dead += 1;
        ctx.log('notifications.mail_dead', { store: storeId, mail: mail.id, kind: mail.kind });
      } else failed += 1;
    }
    return { sent, failed, dead };
  });
}

async function sendStore(ctx: NotificationsContext, storeId: string, now: Date): Promise<SendSummary> {
  const { toSend, skipped } = await takeStore(ctx, storeId, now);
  if (toSend.length === 0) return { sent: 0, failed: 0, dead: 0, skipped };
  const results = await sendAll(ctx, toSend);
  return { ...(await recordStore(ctx, storeId, results, now)), skipped };
}

/** Sends what is due, in every store that has something due. */
export async function sendDue(ctx: NotificationsContext): Promise<SendSummary> {
  const now = ctx.clock.now();
  const total = { sent: 0, failed: 0, dead: 0, skipped: 0 };
  for (const storeId of (await ctx.repository.storesWithMailDue(now)).slice(0, STORES_PER_RUN)) {
    const part = await sendStore(ctx, storeId, now);
    total.sent += part.sent;
    total.failed += part.failed;
    total.dead += part.dead;
    total.skipped += part.skipped;
  }
  return total;
}
