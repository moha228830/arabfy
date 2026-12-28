// The tracking routes of the checkout host (spec 10.4): an order by its link, and by its number and phone.
// Both ask orders, which answers every miss with one message and refuses a source that guesses too often.
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { AppError, isAppError } from '../../../kernel/errors.ts';
import { asciiDigits } from '../../../kernel/phone.ts';
import type { CheckoutPages } from '../application/checkout-pages.ts';
import { fieldsOf } from './form-fields.ts';
import { paramText, typedOf } from './pages-request.ts';
import { STATUS, type PageReplies } from './pages-reply.ts';
import { pick } from './pages-layout.ts';
import { trackFormHtml, trackingPageHtml } from './tracking-html.ts';
import type { PageEnd, PageEndFacts, PageEndSlot } from './page-end.ts';

export interface TrackingRouteDeps {
  readonly pages: CheckoutPages;
  readonly replies: PageReplies;
  readonly onCheckoutHost: { readonly host: RegExp };
  readonly orderExtras?: OrderExtras | undefined;
  readonly pageEnd?: PageEndSlot | undefined;
}

/** HTML other modules add to an order's page (spec 18.14 gift cards, 18.15 review link and offer), already escaped; the composition root supplies it. */
export type OrderExtras = (visit: { readonly subdomain: string; readonly token: string; readonly currency: string; readonly language: 'ar' | 'en' }) => Promise<string>;

const ORDER_NUMBER = /^\d{1,12}$/u;

/** The page is shown with or without what another module adds at its end. */
async function pageEndOf(slot: PageEndSlot | undefined, log: FastifyInstance['log'], facts: PageEndFacts): Promise<PageEnd | undefined> {
  return slot?.(facts).catch((error: unknown) => {
    log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'checkout.pages.page_end_failed');
    return undefined;
  });
}

export function trackingRoutes(deps: TrackingRouteDeps): FastifyPluginAsync {
  const { pages, replies, onCheckoutHost, orderExtras } = deps;
  const endOf = (log: FastifyInstance['log'], facts: PageEndFacts): Promise<PageEnd | undefined> => pageEndOf(deps.pageEnd, log, facts);
  return async (app: FastifyInstance): Promise<void> => {
    app.get('/o/:store/:token', { constraints: onCheckoutHost }, async (request, reply) => {
      try {
        const page = await pages.track({ subdomain: paramText(request, 'store'), ip: request.ip, query: { token: paramText(request, 'token') } });
        const language = replies.languageOf(request);
        // The order's page is shown with or without what others add to it.
        const extra = await orderExtras?.({ subdomain: page.subdomain, token: paramText(request, 'token'), currency: page.view.currency, language }).catch((error: unknown) => {
          request.log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'checkout.pages.order_extras_failed');
          return '';
        });
        const end = await endOf(request.log, { page: 'thanks', subdomain: page.subdomain, language, token: paramText(request, 'token') });
        return replies.page(reply, 200, trackingPageHtml(page, language, replies.sayFor(language), extra), end);
      } catch (error) {
        return replies.problem(request, reply, error);
      }
    });

    app.get('/track/:store', { constraints: onCheckoutHost }, async (request, reply) => {
      try {
        const subdomain = paramText(request, 'store');
        const shop = await pages.shop(subdomain);
        const language = replies.languageOf(request);
        const end = await endOf(request.log, { page: 'track', subdomain, language });
        return replies.page(reply, 200, trackFormHtml({ subdomain, shopName: pick(language, shop.nameAr, shop.nameEn), language, say: replies.sayFor(language), typed: {}, error: undefined }), end);
      } catch (error) {
        return replies.problem(request, reply, error);
      }
    });

    app.post('/track/:store', { constraints: onCheckoutHost, bodyLimit: 16 * 1024 }, async (request, reply) => {
      const subdomain = paramText(request, 'store');
      const language = replies.languageOf(request);
      const typed = typedOf(fieldsOf(request.body), ['number', 'phone']);
      try {
        const digits = asciiDigits(typed['number'] ?? '').trim();
        // A number that is no number is a miss like any other: the same words.
        if (!ORDER_NUMBER.test(digits)) throw new AppError('not_found', 'orders.tracking_not_found');
        const page = await pages.track({ subdomain, ip: request.ip, query: { number: Number(digits), phone: typed['phone'] ?? '' } });
        return replies.page(reply, 200, trackingPageHtml(page, language, replies.sayFor(language)), await endOf(request.log, { page: 'track', subdomain, language }));
      } catch (error) {
        if (!isAppError(error) || (error.kind !== 'not_found' && error.kind !== 'limit') || error.code === 'store.not_found') return replies.problem(request, reply, error);
        // The lookup again, with the reason on top and what was typed kept.
        const shop = await pages.shop(subdomain).catch(() => undefined);
        const html = trackFormHtml({ subdomain, shopName: shop === undefined ? '' : pick(language, shop.nameAr, shop.nameEn), language, say: replies.sayFor(language), typed, error: replies.sentence(error, language) });
        return replies.page(reply, STATUS[error.kind] ?? 404, html, await endOf(request.log, { page: 'track', subdomain, language }));
      }
    });
  };
}
