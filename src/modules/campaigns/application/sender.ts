// The campaign job (spec 18.15): starts what is due, then sends in batches, never inside a request and never a second time.
// A row is claimed in a transaction of its own, the mail goes out with no transaction held (SCL-15), and the answer is
// written back: not taken → try again later; taken or unknown → never again.
import { randomBytes } from 'node:crypto';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { ATTEMPTS_MAX, CLAIM_HOLD_MS, DAILY_LIMIT, RATE_PER_MINUTE, retryDelayMs } from '../domain/campaign.ts';
import { mailFor, type Addresses } from './compose-mail.ts';
import type { CampaignMailer, CampaignsRepository } from './ports.ts';

export interface SenderDeps {
  readonly repository: CampaignsRepository;
  readonly mailer: CampaignMailer;
  readonly addresses: Addresses;
  /** The store's plan (spec 13): it sets the daily ceiling. */
  planOf(storeId: string): Promise<keyof typeof DAILY_LIMIT>;
  readonly clock?: Clock | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

export interface CampaignSender {
  run(): Promise<{ readonly sent: number; readonly failed: number }>;
}

export const newToken = (): string => randomBytes(24).toString('base64url');

export function createCampaignSender(deps: SenderDeps): CampaignSender {
  const clock = deps.clock ?? systemClock;

  async function runStore(storeId: string, counts: { sent: number; failed: number }): Promise<void> {
    const store = await deps.repository.storeById(storeId);
    if (store === undefined) return;
    const perDay = DAILY_LIMIT[await deps.planOf(storeId)];
    const now = clock.now();
    const batch = await deps.repository.inStore(storeId, async (tx) => {
      for (const campaign of await tx.due(now)) {
        if (await tx.move(campaign.id, ['scheduled'], 'sending', { at: now })) await tx.addRecipients(campaign.id, campaign.segmentId, newToken, now);
      }
      await tx.failStale(new Date(now.getTime() - CLAIM_HOLD_MS));
      const claimed = await tx.claim(now, { perMinute: RATE_PER_MINUTE, perDay });
      const mails = [];
      for (const row of claimed) mails.push({ row, mail: await mailFor(tx, { store, campaignId: row.campaignId, content: row.content, language: row.language, token: row.token, to: row.email, addresses: deps.addresses }) });
      return mails;
    });
    for (const { row, mail } of batch) {
      try {
        await deps.mailer.send(mail);
        await deps.repository.inStore(storeId, (tx) => tx.sent(row.recipientId, clock.now()));
        counts.sent += 1;
      } catch (error) {
        deps.onError?.(error);
        const again = deps.mailer.notTaken(error) && row.attempts < ATTEMPTS_MAX;
        await deps.repository.inStore(storeId, (tx) =>
          again ? tx.retry(row.recipientId, new Date(clock.now().getTime() + retryDelayMs(row.attempts)), 'not_accepted') : tx.failed(row.recipientId, deps.mailer.notTaken(error) ? 'not_accepted' : 'outcome_unknown'),
        );
        if (!again) counts.failed += 1;
      }
    }
    await deps.repository.inStore(storeId, (tx) => tx.finishDone(clock.now()));
  }

  return {
    async run() {
      const counts = { sent: 0, failed: 0 };
      for (const storeId of await deps.repository.storesWithWork(clock.now())) {
        try {
          await runStore(storeId, counts);
        } catch (error) {
          deps.onError?.(error);
        }
      }
      return counts;
    },
  };
}
