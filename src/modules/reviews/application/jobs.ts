// The review job (spec 18.15): invites the buyers of newly delivered orders by e-mail, once, and deletes the photo files
// of reviews that are gone. No provider call inside a transaction (SCL-15): the invitation is marked first, then sent,
// so a failure loses one mail rather than sending it twice; the link stays on the order's status page.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { REVIEW_LINK_DAYS } from '../domain/review.ts';
import type { ReviewMailer, ReviewPhotos, ReviewsRepository } from './ports.ts';
import { ensureAddress } from './service.ts';

export const INVITE_BATCH = 50;
/** An order delivered longer ago than this is not invited (the feature must not mail a whole history). */
export const INVITE_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ReviewJobDeps {
  readonly repository: ReviewsRepository;
  readonly photos: ReviewPhotos;
  readonly mailer: ReviewMailer;
  readonly linkOrigin: string;
  readonly clock?: Clock | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

const WORDS = {
  ar: { subject: (shop: string) => `ما رأيك في طلبك من ${shop}؟`, text: (number: number, url: string) => `وصل طلبك رقم ${number}. قيّم ما اشتريت من هذا الرابط، وهو يعمل ${REVIEW_LINK_DAYS} يومًا:\n${url}\n` },
  en: { subject: (shop: string) => `How was your order from ${shop}?`, text: (number: number, url: string) => `Your order #${number} was delivered. Review what you bought with this link, which works for ${REVIEW_LINK_DAYS} days:\n${url}\n` },
} as const;

export function createReviewJob(deps: ReviewJobDeps): { run(): Promise<{ readonly invited: number; readonly purged: number }> } {
  const clock = deps.clock ?? systemClock;
  return {
    async run() {
      const now = clock.now();
      const since = new Date(now.getTime() - INVITE_WINDOW_DAYS * DAY_MS);
      let invited = 0;
      let purged = 0;
      for (const storeId of await deps.repository.storesWithWork(since)) {
        const store = await deps.repository.storeById(storeId);
        if (store === undefined) continue;
        const { mails, files } = await deps.repository.inStore(storeId, async (tx) => {
          const settings = await tx.settings();
          const due: { readonly to: string; readonly subject: string; readonly text: string; readonly key: string }[] = [];
          for (const order of await tx.deliveredToInvite(since, INVITE_BATCH)) {
            const url = await ensureAddress(tx, deps.linkOrigin, store.subdomain, order.orderId, now);
            // Marked either way: an order that gets no mail must not be looked at again and again.
            await tx.markInvited(order.orderId, now);
            if (!settings.invites || order.email === '') continue;
            const words = WORDS[order.language];
            due.push({ to: order.email, subject: words.subject(order.language === 'en' && store.nameEn !== '' ? store.nameEn : store.nameAr), text: words.text(order.number, url), key: `review_invite:${order.orderId}` });
          }
          return { mails: due, files: await tx.purgeQueue(INVITE_BATCH) };
        });
        for (const mail of mails) {
          try {
            await deps.mailer.send({ to: mail.to, subject: mail.subject, text: mail.text, idempotencyKey: mail.key });
            invited += 1;
          } catch (error) {
            deps.onError?.(error);
          }
        }
        for (const mediaId of files) {
          try {
            await deps.photos.drop(storeId, mediaId);
            await deps.repository.inStore(storeId, (tx) => tx.dequeuePurge(mediaId));
            purged += 1;
          } catch (error) {
            deps.onError?.(error);
          }
        }
      }
      return { invited, purged };
    },
  };
}
