// Milestone 27 part B put together (spec 18.15): reviews, campaigns and the post-purchase offer. The merchant's routes go
// on the application server; the buyer's pages go on the checkout host; the jobs go to the background.
import type { FastifyPluginAsync } from 'fastify';
import type { Actor } from '../kernel/actor.ts';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { AppError, isAppError } from '../kernel/errors.ts';
import { mergeMessages } from '../kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog, type Dictionary, type Language } from '../kernel/http/messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import { checkoutOrigin, type UrlConfig } from '../kernel/http/urls.ts';
import type { MailPost } from '../kernel/mail/http-mail.ts';
import { safeError } from '../kernel/redact.ts';
import { pageReplies } from '../modules/checkout/http/pages-reply.ts';
import { pick, shell } from '../modules/checkout/http/pages-layout.ts';
import { PAGES_MESSAGES } from '../modules/checkout/http/pages-messages.ts';
import { mediaUrl, type MediaService } from '../modules/media/index.ts';
import { MEDIA_MESSAGES } from '../modules/media/http/messages.ts';
import { createReviewJob, createReviewsService, type ReviewPhotos, type ReviewsService } from '../modules/reviews/index.ts';
import { REVIEWS_MESSAGES } from '../modules/reviews/http/messages.ts';
import { reviewPages, type ReviewFrame } from '../modules/reviews/http/review-pages.ts';
import { reviewRoutes } from '../modules/reviews/http/review-routes.ts';
import { createPostgresReviews } from '../modules/reviews/infra/postgres-reviews.ts';
import { logLine } from './log.ts';

export interface M27bInput {
  readonly db: Database;
  readonly clock: Clock;
  readonly urls: UrlConfig;
  /** Asked when a photo is kept or dropped: the media service is composed after this. */
  readonly media: () => MediaService;
  readonly mail: { send(mail: MailPost): Promise<void> };
}

export interface M27bComposition {
  readonly reviews: ReviewsService;
  readonly plugins: readonly RoutePlugin[];
  /** The buyer's pages, for the checkout host. */
  readonly pages: readonly FastifyPluginAsync[];
  readonly jobs: readonly { readonly name: string; readonly run: () => Promise<unknown>; readonly everyMs: number }[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
}

const PHOTO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

/** The photos of reviews go through the media module's own upload: its type and size checks and its re-encoding. */
function reviewPhotos(input: M27bInput): ReviewPhotos {
  const actor = (storeId: string): Actor => ({ kind: 'app', id: 'reviews', storeId, scopes: new Set(['write_products']) });
  return {
    async keep(storeId, file) {
      if (!PHOTO_TYPES.has(file.contentType)) throw new AppError('invalid', 'media.type_refused');
      const { media, created } = await input.media().upload(actor(storeId), storeId, file);
      return { mediaId: media.id, src: mediaUrl(input.urls, storeId, media), owned: created };
    },
    async drop(storeId, mediaId) {
      try {
        await input.media().remove(actor(storeId), storeId, mediaId);
      } catch (error) {
        // Already gone, or something else uses the file: either way there is nothing left for the review to delete.
        if (!isAppError(error) || (error.kind !== 'not_found' && error.kind !== 'conflict')) throw error;
      }
    },
  };
}

export function composeM27b(input: M27bInput): M27bComposition {
  const { db, clock, urls } = input;
  const origin = checkoutOrigin(urls);
  const onCheckoutHost = { host: new RegExp(`^checkout\\.${urls.storesDomain.replaceAll('.', '\\.')}(:\\d+)?$`, 'iu') };
  const messages = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, PAGES_MESSAGES, MEDIA_MESSAGES, REVIEWS_MESSAGES));
  const replies = pageReplies(urls, messages);

  const repository = createPostgresReviews(db);
  const photos = reviewPhotos(input);
  const reviews = createReviewsService({ repository, photos, clock, linkOrigin: origin });
  const reviewJob = createReviewJob({ repository, photos, clock, linkOrigin: origin, mailer: { send: (mail) => input.mail.send(mail) }, onError: (error) => logLine('reviews.job_failed', { error: safeError(error) }) });

  const frame: ReviewFrame = {
    languageOf: (request) => replies.languageOf(request),
    page: (reply, status, page) => replies.html(reply, status, shell({ language: page.language, title: page.title, shopName: page.store === undefined ? '' : pick(page.language, page.store.nameAr, page.store.nameEn), subdomain: page.store?.subdomain, body: page.body })),
    problem: (request, reply, error) => replies.problem(request, reply, error),
    sentence: (error, language) => replies.sentence(error, language),
  };

  return {
    reviews,
    plugins: [reviewRoutes({ reviews })],
    pages: [reviewPages({ reviews, frame, onCheckoutHost, origin })],
    jobs: [{ name: 'review_invites', run: () => reviewJob.run(), everyMs: 60_000 }],
    messages: REVIEWS_MESSAGES,
  };
}
