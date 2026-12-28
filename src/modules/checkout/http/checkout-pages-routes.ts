// The shopper's checkout pages (spec 10.2, 10.4), on the instance that serves the stores domain.
//
//   store host      POST /checkout            the theme's `{% form 'checkout' %}`: makes a session from the cart cookie
//                                             and sends the browser to the checkout host (303)
//   checkout host   GET  /c/:token            the page: lines, the server's totals, the form
//                   POST /c/:token            places the order once (303 to the tracking page), or, for the preview button and the
//                                             zone and payment-method buttons, quotes again and draws the page with what was typed
//                   GET  /o/:store/:token     the order's tracking page (state, lines, zone; never the address)
//                   GET  /track/:store        look an order up by its number and phone
//                   POST /track/:store        the same lookup, one message for every miss, rate limited by orders
//                   GET  /checkout.css        the one stylesheet (the pages have no inline style and no script)
//
// The checkout routes carry a host constraint: only `checkout.<stores domain>` reaches them; on any other host the
// request falls through to the storefront as if they did not exist. The store is named in the path of the
// tracking links (`/o/<store>/<token>`) because the host does not name one and a tracking token is unique per store.
// The Idempotency-Key (spec 10.2) is read from its header when the request has one, else from the page's hidden
// field `idempotency_key`; a submit with neither is refused. The page needs no script to send it.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { AppError, isAppError } from '../../../kernel/errors.ts';
import { checkoutHostPattern, classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { languageChoice, withLanguage } from '../../../kernel/http/language.ts';
import type { MessageCatalog } from '../../../kernel/http/messages.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import { checkoutOrigin, storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { CheckoutPages } from '../application/checkout-pages.ts';
import { NO_STYLE } from '../application/page-style.ts';
import type { CheckoutView } from '../application/sessions.ts';
import { checkoutPageHtml } from './checkout-page-html.ts';
import { fieldsOf } from './form-fields.ts';
import { GIFT_FIELDS, giftCodesOf } from './gift-card-field.ts';
import { cookieValue, fromOtherSite, installFormParser, paramText, queryText, typedOf } from './pages-request.ts';
import { refusePreviewCheckout, type PreviewBarFor } from './preview-refusal.ts';
import { pageReplies, STATUS, type PageReplies } from './pages-reply.ts';
import { STYLESHEET_PATH, stylesheetFor } from './pages-layout.ts';
import { trackingRoutes, type OrderExtras } from './tracking-routes.ts';
import type { PageEndSlot } from './page-end.ts';

/** What the pages ask of the platform's font folder (themes/_fonts): a file by name, nothing else. The themes module's `PlatformFonts` fits it. */
export interface PageFonts {
  read(file: string): Promise<{ readonly body: Buffer; readonly contentType: string } | undefined>;
}

/** The path the fonts are served under, the same on every host of the stores domain. */
const FONTS_PREFIX = '/_fonts/';

export interface CheckoutPagesRouteDeps {
  readonly pages: CheckoutPages;
  readonly urls: UrlConfig;
  /** Kernel, checkout, orders, catalog and pages dictionaries, merged by the composition root. */
  readonly messages: MessageCatalog;
  /** The platform's fonts, served under /_fonts/ on the checkout host too (the pages wear the platform's Arabic face). */
  readonly platformFonts?: PageFonts;
  /** The engine's preview bar for a preview address's store: the page that refuses a checkout from a preview carries it like every preview page (EDT-11). */
  readonly previewBar?: PreviewBarFor;
  /** m27 B: the review link and the offer on an order's page. */
  readonly orderExtras?: OrderExtras | undefined;
  /** What other modules add at the end of the checkout host's pages, from their facts. */
  readonly pageEnd?: PageEndSlot | undefined;
}

const BODY_LIMIT_BYTES = 16 * 1024;
const FIELDS = ['seen_total', 'name', 'phone', 'email', 'city', 'line1', 'line2', 'notes', 'zone_id', 'method_id', 'pickup_id', 'slot_id', 'payment_method', 'coupon', 'redeem_points', 'marketing_consent', ...GIFT_FIELDS] as const;
const KEY_MAX = 255;

function plain(reply: FastifyReply, status: number, text: string): FastifyReply {
  return reply.code(status).header('content-type', 'text/plain; charset=utf-8').send(text);
}

async function render(deps: CheckoutPagesRouteDeps, replies: PageReplies, request: FastifyRequest, reply: FastifyReply, input: { readonly token: string; readonly view: CheckoutView; readonly status: number; readonly typed: Record<string, string>; readonly error: string | undefined; readonly waitMinutes?: number | undefined }): Promise<FastifyReply> {
  const language = replies.languageOf(request);
  const couponNotice = input.view.couponError === undefined ? undefined : replies.sentence(input.view.couponError, language);
  const page = checkoutPageHtml({ view: input.view, language, say: replies.sayFor(language), token: input.token, typed: input.typed, error: input.error, waitMinutes: input.waitMinutes, couponNotice, storeUrl: `${storeOrigin(deps.urls, input.view.subdomain)}/cart?lang=${language}` });
  const totals = input.view.totals;
  // The form is shown with or without what another module adds at its end.
  const end = await deps.pageEnd?.({ page: 'checkout', subdomain: input.view.subdomain, language, total: totals === undefined ? undefined : { minor: totals.totalMinor, currency: input.view.currency } }).catch((error: unknown) => {
    request.log.warn({ errorName: error instanceof Error ? error.name : 'unknown' }, 'checkout.pages.page_end_failed');
    return undefined;
  });
  return replies.page(reply, input.status, page, end);
}

/** ORD-16: the minutes a shopper must wait, when the refusal is the hourly cap (orders say the seconds). */
function waitMinutesOf(error: AppError): number | undefined {
  const seconds = error.code === 'orders.ip_cap' ? error.details?.['retryAfterSeconds'] : undefined;
  return typeof seconds === 'number' ? Math.max(1, Math.ceil(seconds / 60)) : undefined;
}

export function checkoutPagesRoutes(deps: CheckoutPagesRouteDeps): FastifyPluginAsync {
  const { pages, urls } = deps;
  const replies = pageReplies(urls, deps.messages);
  const origin = checkoutOrigin(urls);
  const onCheckoutHost = { host: checkoutHostPattern(urls) };

  return async (app: FastifyInstance): Promise<void> => {
    installFormParser(app);

    // The store host's form: a session for the cart, and the browser goes to the checkout host.
    app.post('/checkout', { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      reply.header('cache-control', 'no-store');
      setStorefrontHeaders(reply, urls);
      const host = classifyHost(normalizeHostHeader(request.headers.host), urls);
      // A preview address makes no order, whatever its page's button did (spec 11.4.1, EDT-10).
      if (host.kind === 'preview') return refusePreviewCheckout(request, reply, { urls, messages: deps.messages, subdomain: host.subdomain, previewBar: deps.previewBar });
      if (host.kind !== 'store') return plain(reply, 404, 'Not found');
      // A checkout started from a page of another origin (another store included): refused.
      if (fromOtherSite(request, storeOrigin(urls, host.subdomain))) return plain(reply, 403, 'Forbidden');
      try {
        const started = await pages.start({ subdomain: host.subdomain, cartToken: cookieValue(request.headers.cookie) });
        // The page the shopper pressed it on says its language (a hidden field the engine adds to the form); the checkout page keeps it.
        const language = languageChoice(fieldsOf(request.body).first('lang'));
        return reply.code(303).header('location', started === undefined ? withLanguage('/cart', language) : withLanguage(`${origin}/c/${started.token}`, language)).send();
      } catch (error) {
        if (isAppError(error) && error.kind === 'not_found') return plain(reply, 404, 'Not found');
        // A paused store takes no checkout: the cart page the shopper is sent to says why.
        if (isAppError(error) && error.code === 'checkout.store_paused') return reply.code(303).header('location', '/cart').send();
        request.log.error({ errorName: error instanceof Error ? error.name : 'unknown' }, 'checkout.pages.unhandled');
        return plain(reply, 500, 'Internal error');
      }
    });

    app.get(STYLESHEET_PATH, { constraints: onCheckoutHost }, async (request, reply) => {
      // The store's accent colour and font, from its published theme's settings as data; the engine's own look when there are none.
      const style = await pages.style(queryText(request, 's') ?? '').catch(() => NO_STYLE);
      return replies.secure(reply).code(200).header('content-type', 'text/css; charset=utf-8').header('cache-control', 'public, max-age=60').send(stylesheetFor(style));
    });

    const fonts = deps.platformFonts;
    if (fonts !== undefined) {
      app.get<{ Params: { '*': string } }>(`${FONTS_PREFIX}*`, { constraints: onCheckoutHost }, async (request, reply) => {
        const file = await fonts.read(request.params['*']);
        if (file === undefined) return plain(reply, 404, 'Not found');
        return replies.secure(reply).code(200).header('content-type', file.contentType).header('cache-control', 'public, max-age=86400').send(file.body);
      });
    }

    app.get('/c/:token', { constraints: onCheckoutHost }, async (request, reply) => {
      const token = paramText(request, 'token');
      try {
        // The links of the choices that move the total (zone, payment method) name their fields like the order form does; `zone` and `method` are the older spellings.
        const coupon = queryText(request, 'coupon');
        const view = await pages.open(token, { zoneId: queryText(request, 'zone_id') ?? queryText(request, 'zone'), method: queryText(request, 'payment_method') ?? queryText(request, 'method'), coupon });
        return render(deps, replies, request, reply, { token, view, status: 200, typed: coupon === undefined ? {} : { coupon }, error: undefined });
      } catch (error) {
        return replies.problem(request, reply, error);
      }
    });

    app.post('/c/:token', { constraints: onCheckoutHost, bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      const token = paramText(request, 'token');
      const language = replies.languageOf(request);
      if (fromOtherSite(request, origin)) return replies.problem(request, reply, new AppError('forbidden', 'csrf.origin'));
      const fields = fieldsOf(request.body);
      const typed = typedOf(fields, FIELDS);
      const selection = { zoneId: typed['zone_id'], methodId: typed['method_id'], pickupId: typed['pickup_id'], slotId: typed['slot_id'], method: typed['payment_method'], coupon: typed['coupon'], giftCodes: giftCodesOf(typed), redeemPoints: typed['redeem_points'], ip: request.ip };
      // The preview button, and the buttons of the choices that move the total (a zone, a payment method): the server's quote for what is
      // typed with the choice applied, the page again with every typed value in it, and nothing placed, held, consumed or kept.
      const pickedZone = fields.first('pick_zone');
      const pickedMethod = fields.first('pick_method');
      const pickedDelivery = fields.first('pick_delivery_method');
      const pickedPickup = fields.first('pick_pickup');
      const pickedSlot = fields.first('pick_slot');
      const asksAgain = fields.first('intent') === 'preview' || fields.first('intent') === 'update';
      if (asksAgain || [pickedZone, pickedMethod, pickedDelivery, pickedPickup, pickedSlot].some((v) => v !== undefined)) {
        try {
          const quoted = {
            ...selection,
            method: pickedMethod ?? selection.method,
            // A zone means delivery (the pickup and the window of the other way go), a new zone or method keeps the window only if it is still open.
            zoneId: pickedZone ?? selection.zoneId,
            methodId: pickedZone !== undefined ? '' : pickedDelivery === undefined ? selection.methodId : pickedDelivery === 'default' ? '' : pickedDelivery,
            pickupId: pickedZone !== undefined || pickedDelivery !== undefined ? '' : (pickedPickup ?? selection.pickupId),
            slotId: pickedPickup !== undefined ? '' : (pickedSlot ?? selection.slotId),
          };
          return render(deps, replies, request, reply, { token, view: await pages.open(token, quoted), status: 200, typed, error: undefined });
        } catch (error) {
          return replies.problem(request, reply, error);
        }
      }
      const fromHeader = request.headers['idempotency-key'];
      const key = (typeof fromHeader === 'string' ? fromHeader : (fields.first('idempotency_key') ?? '')).trim();
      try {
        if (key === '' || key.length > KEY_MAX) throw new AppError('invalid', 'pages.key_missing');
        const placed = await pages.place({
          token,
          idempotencyKey: key,
          ip: request.ip,
          language,
          form: {
            name: typed['name'] ?? '',
            phone: typed['phone'] ?? '',
            email: typed['email'] ?? '',
            city: typed['city'] ?? '',
            line1: typed['line1'] ?? '',
            line2: typed['line2'] ?? '',
            notes: typed['notes'] ?? '',
            zoneId: typed['zone_id'] ?? '',
            methodId: typed['method_id'] ?? '',
            pickupId: typed['pickup_id'] ?? '',
            slotId: typed['slot_id'] ?? '',
            method: typed['payment_method'] ?? '',
            coupon: typed['coupon'] ?? '',
            giftCodes: giftCodesOf(typed),
            redeemPoints: typed['redeem_points'] ?? '',
            marketingConsent: typed['marketing_consent'] === 'yes',
            seenTotal: (typed['seen_total'] ?? '').trim(),
          },
        });
        return reply.code(303).header('location', withLanguage(`/o/${placed.subdomain}/${placed.order.trackingToken}`, languageChoice(queryText(request, 'lang')))).header('cache-control', 'no-store').send();
      } catch (error) {
        if (!isAppError(error) || error.kind === 'not_found' || error.kind === 'internal') return replies.problem(request, reply, error);
        // A refusal the shopper can act on: the form again, what they typed in it, and the reason on top.
        try {
          const view = await pages.open(token, selection);
          return render(deps, replies, request, reply, { token, view, status: STATUS[error.kind] ?? 400, typed, error: replies.sentence(error, language), waitMinutes: waitMinutesOf(error) });
        } catch {
          // The session is gone or used (a second submit with another order): the notice, with the original reason.
          return replies.problem(request, reply, error);
        }
      }
    });

    await app.register(trackingRoutes({ pages, replies, onCheckoutHost, orderExtras: deps.orderExtras, pageEnd: deps.pageEnd }));
  };
}
