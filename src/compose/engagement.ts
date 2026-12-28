// The engagement features (spec 18.15): reviews, campaigns and the post-purchase offer, each a feature of its own. The
// merchant's routes go on the application server; the buyer's pages go on the checkout host; the jobs go to the background.
import type { Actor } from '../kernel/actor.ts';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { AppError, isAppError } from '../kernel/errors.ts';
import type { Tx } from '../kernel/db/index.ts';
import { mergeMessages } from '../kernel/http/merge-messages.ts';
import { KERNEL_MESSAGES, createMessageCatalog } from '../kernel/http/messages.ts';
import { checkoutOrigin, mediaOrigin, storeOrigin, type UrlConfig } from '../kernel/http/urls.ts';
import { mailNotTaken, type MailPost } from '../kernel/mail/http-mail.ts';
import { safeError } from '../kernel/redact.ts';
import { createCampaignSender, createCampaignsService, type CampaignsService } from '../modules/campaigns/index.ts';
import { campaignRoutes } from '../modules/campaigns/http/campaign-routes.ts';
import { CAMPAIGNS_MESSAGES } from '../modules/campaigns/http/messages.ts';
import { unsubscribePages, type UnsubscribeFrame } from '../modules/campaigns/http/unsubscribe-pages.ts';
import { createPostgresCampaigns, type CampaignData } from '../modules/campaigns/infra/postgres-campaigns.ts';
import { pageReplies } from '../modules/checkout/http/pages-reply.ts';
import { amount, esc, pick, shell } from '../modules/checkout/http/pages-layout.ts';
import { PAGES_MESSAGES } from '../modules/checkout/http/pages-messages.ts';
import { recordMarketingConsent } from '../modules/customers/infra/consent-sql.ts';
import { CUSTOMER_STATS, segmentConditionOf } from '../modules/customers/infra/segment-sql.ts';
import { isMediaType, mediaPath, mediaUrl, type MediaService } from '../modules/media/index.ts';
import { MEDIA_MESSAGES } from '../modules/media/http/messages.ts';
import { createReviewJob, createReviewsService, type ReviewPhotos, type ReviewsService } from '../modules/reviews/index.ts';
import { REVIEWS_MESSAGES } from '../modules/reviews/http/messages.ts';
import { reviewPages, type ReviewFrame } from '../modules/reviews/http/review-pages.ts';
import { reviewLinkHtml } from '../modules/reviews/http/review-page-html.ts';
import { reviewRoutes } from '../modules/reviews/http/review-routes.ts';
import { createPostgresReviews } from '../modules/reviews/infra/postgres-reviews.ts';
import type { PlanCode } from '../modules/plans/index.ts';
import { addOfferLine } from '../modules/orders/infra/offer-line-sql.ts';
import { issueSingleUseCode } from '../modules/checkout/infra/owner-sql.ts';
import { postgresHoldData } from '../modules/checkout/infra/postgres-checkout.ts';
import type { OrderExtras } from '../modules/checkout/http/tracking-routes.ts';
import { createOffersService, createShopperOffers, type OffersService } from '../modules/offers/index.ts';
import { OFFERS_MESSAGES } from '../modules/offers/http/messages.ts';
import { offerCardHtml } from '../modules/offers/http/offer-card-html.ts';
import { offerPages } from '../modules/offers/http/offer-pages.ts';
import { offerRoutes } from '../modules/offers/http/offer-routes.ts';
import { createPostgresOffers } from '../modules/offers/infra/postgres-offers.ts';
import type { PaymentsService } from '../modules/payments/index.ts';
import { checkoutHostPattern } from '../kernel/http/hosts.ts';
import type { Feature } from './feature.ts';
import { planRepository } from './plan-repository.ts';
import { logLine } from './log.ts';

export interface EngagementInput {
  readonly db: Database;
  readonly clock: Clock;
  readonly urls: UrlConfig;
  /** Asked when a photo is kept or dropped: the media service is composed after this. */
  readonly media: () => MediaService;
  readonly mail: { send(mail: MailPost): Promise<void> };
  /** The card payment of a linked order (the offer after a card purchase). */
  readonly payments: Pick<PaymentsService, 'startPayment'>;
  /** The e-mail of the person signed in: where a test campaign goes. */
  readonly emailOf: (actor: Actor) => Promise<string | undefined>;
}

export interface EngagementComposition {
  readonly reviews: ReviewsService;
  readonly campaigns: CampaignsService;
  readonly offers: OffersService;
  /** Reviews, campaigns and the offer, in that order. */
  readonly features: readonly Feature[];
}

const isPhoto = (type: string): boolean => type === 'image/png' || type === 'image/jpeg' || type === 'image/webp';

const photoActor = (storeId: string): Actor => ({ kind: 'app', id: 'reviews', storeId, scopes: new Set(['write_products']) });

/** The photos of reviews go through the media module's own upload: its type and size checks and its re-encoding. */
function reviewPhotos(input: EngagementInput): ReviewPhotos {
  return {
    async keep(storeId, file) {
      if (!isPhoto(file.contentType)) throw new AppError('invalid', 'media.type_refused');
      const { media, created } = await input.media().upload(photoActor(storeId), storeId, file);
      return { mediaId: media.id, src: mediaUrl(input.urls, storeId, media), owned: created };
    },
    async drop(storeId, mediaId) {
      try {
        await input.media().remove(photoActor(storeId), storeId, mediaId);
      } catch (error) {
        // Already gone, or something else uses the file: either way there is nothing left for the review to delete.
        if (!isAppError(error) || (error.kind !== 'not_found' && error.kind !== 'conflict')) throw error;
      }
    },
  };
}

/** A segment's rule and a media address are other modules' business; the composition root hands them to campaigns. */
function campaignData(urls: UrlConfig): CampaignData {
  return {
    statsJoin: CUSTOMER_STATS,
    recordMarketingConsent,
    segmentCondition: (tx: Tx, storeId, segmentId) => segmentConditionOf(tx, storeId, segmentId),
    mediaSrc: (storeId, object) => (isMediaType(object.contentType) ? `${mediaOrigin(urls)}${mediaPath(storeId, { id: object.id, contentType: object.contentType })}` : ''),
    money: (minor, currency, language) => amount(minor, currency, language),
  };
}

export function composeEngagement(input: EngagementInput): EngagementComposition {
  const { db, clock, urls } = input;
  const origin = checkoutOrigin(urls);
  const onCheckoutHost = { host: checkoutHostPattern(urls) };
  const messages = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, PAGES_MESSAGES, MEDIA_MESSAGES, REVIEWS_MESSAGES, CAMPAIGNS_MESSAGES, OFFERS_MESSAGES));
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

  const campaignRepository = createPostgresCampaigns(db, campaignData(urls));
  const addresses = { storeOrigin: (subdomain: string) => storeOrigin(urls, subdomain), unsubscribe: (subdomain: string, token: string) => `${origin}/u/${subdomain}/${token}` };
  const mailer = { send: (mail: MailPost) => input.mail.send(mail), notTaken: mailNotTaken };
  const campaigns = createCampaignsService({ repository: campaignRepository, mailer, addresses, emailOf: input.emailOf, clock });
  const plans = planRepository(db);
  const sender = createCampaignSender({
    repository: campaignRepository,
    mailer,
    addresses,
    clock,
    planOf: async (storeId): Promise<PlanCode> => (await plans.overviewOf(storeId, clock.now()))?.plan.code ?? 'starter',
    onError: (error) => logLine('campaigns.send_failed', { error: safeError(error) }),
  });
  const unsubscribeFrame: UnsubscribeFrame = {
    languageOf: (request) => replies.languageOf(request),
    page: (reply, status, page) => frame.page(reply, status, page),
    say: (code, language) => replies.sayFor(language)(code),
    notFound: (request, reply) => replies.problem(request, reply, new AppError('not_found', 'campaigns.not_found')),
  };

  const offerRepository = createPostgresOffers(db, postgresHoldData, { addOfferLine, issueSingleUseCode });
  const offers = createOffersService({ repository: offerRepository, clock });
  const shopper = createShopperOffers({ repository: offerRepository, payments: input.payments, clock });
  // What an order's own page shows: the review link, then the offer.
  const reviewSection: OrderExtras = async ({ subdomain, token, language }) => {
    const link = await reviews.linkForVisit(subdomain, token);
    return link === undefined ? '' : reviewLinkHtml(link, language);
  };
  const offerSection: OrderExtras = async ({ subdomain, token, language }) => {
    const card = await shopper.card({ subdomain, token });
    return card === undefined ? '' : offerCardHtml(card, language, `/o/${encodeURIComponent(subdomain)}/${encodeURIComponent(token)}/offer`, { esc, amount });
  };

  const reviewsFeature: Feature = {
    id: 'reviews',
    routes: [reviewRoutes({ reviews })],
    messages: REVIEWS_MESSAGES,
    jobs: [{ name: 'review_invites', run: () => reviewJob.run(), every: 'reviewInvitesMs' }],
    storefront: { checkoutHost: [reviewPages({ reviews, frame, onCheckoutHost, origin })], orderSection: reviewSection },
  };
  const campaignsFeature: Feature = {
    id: 'campaigns',
    routes: [campaignRoutes({ campaigns })],
    messages: CAMPAIGNS_MESSAGES,
    jobs: [{ name: 'campaign_sends', run: () => sender.run(), every: 'campaignSendsMs' }],
    storefront: { checkoutHost: [unsubscribePages({ campaigns, frame: unsubscribeFrame, onCheckoutHost })] },
  };
  const offersFeature: Feature = {
    id: 'offers',
    routes: [offerRoutes({ offers })],
    messages: OFFERS_MESSAGES,
    storefront: { checkoutHost: [offerPages({ offers: shopper, onCheckoutHost, origin, problem: (request, reply, error) => replies.problem(request, reply, error) })], orderSection: offerSection },
  };
  return { reviews, campaigns, offers, features: [reviewsFeature, campaignsFeature, offersFeature] };
}
