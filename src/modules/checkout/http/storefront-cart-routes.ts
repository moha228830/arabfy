// The store host's cart door (spec 10.1; theme-liquid: `{% form 'cart_add' %}` posts
// to /cart/add with the variant in the field `id`, `{% form 'cart_update' %}` posts
// to /cart/update with one `updates[]` quantity per line of `cart.items`). A Fastify
// plugin for the instance that serves the stores domain, beside the storefront's own
// plugin: a static route wins over its wildcard.
//
//   POST /cart/add      id (variant), quantity (default 1), addons[] (option ids), note
//   POST /cart/change   id (a line's key in cart.items) or line (1-based), quantity (0 removes)
//   POST /cart/update   updates[]  one quantity per line, in the order of cart.items
//   GET  /cart.json     the cart as JSON (GET /cart is the theme's cart page)
//
// A browser posts a urlencoded form and gets a redirect back; a script sends
// `Accept: application/json` (or a JSON body) and gets the cart. The cart's cookie is
// `__Host-cart`, HttpOnly, Secure, SameSite=Lax, set on the store host only. Nothing
// the browser sends about a price or a total is read: the fields above are all there is.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { isAppError, type AppError } from '../../../kernel/errors.ts';
import { buildSetCookie, HOST_PREFIX } from '../../../kernel/http/cookies.ts';
import { classifyHost, normalizeHostHeader } from '../../../kernel/http/hosts.ts';
import { KERNEL_MESSAGES, createMessageCatalog, messageFor, pickLanguage, type Language, type MessageCatalog } from '../../../kernel/http/messages.ts';
import { mergeMessages } from '../../../kernel/http/merge-messages.ts';
import { setStorefrontHeaders } from '../../../kernel/http/storefront-headers.ts';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import { previewOrigin, storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { CartResult } from '../application/cart.ts';
import type { StorefrontCheckout } from '../application/service.ts';
import { CART_IDLE_DAYS } from '../application/sweeper.ts';
import { CHECKOUT_MESSAGES } from './messages.ts';
import { languageChoice, withLanguage } from '../../../kernel/http/language.ts';
import { fieldsOf, integerOf, returnPath, type Fields } from './form-fields.ts';

export interface StorefrontCartDeps {
  readonly checkout: StorefrontCheckout;
  readonly urls: UrlConfig;
}

const CART_COOKIE = `${HOST_PREFIX}cart`;
const COOKIE_SECONDS = CART_IDLE_DAYS * 24 * 60 * 60;
const BODY_LIMIT_BYTES = 16 * 1024;
const STATUS: Readonly<Record<string, number>> = { invalid: 400, not_found: 404, conflict: 409, limit: 429, forbidden: 403 };

const catalog = createMessageCatalog(mergeMessages(KERNEL_MESSAGES, CHECKOUT_MESSAGES));

function cookieValue(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at !== -1 && part.slice(0, at).trim() === CART_COOKIE) return part.slice(at + 1).trim();
  }
  return undefined;
}

const wantsJson = (request: FastifyRequest): boolean => (request.headers.accept ?? '').includes('application/json') || request.headers['content-type']?.startsWith('application/json') === true;

function plain(reply: FastifyReply, status: number, text: string): FastifyReply {
  return reply.code(status).header('content-type', 'text/plain; charset=utf-8').send(text);
}

function refuse(request: FastifyRequest, reply: FastifyReply, error: AppError): FastifyReply {
  const status = STATUS[error.kind] ?? 500;
  const language = pickLanguage(request.headers['accept-language']);
  const text = status === 500 ? 'Internal error' : messageFor(catalog, error.kind, error.code, language);
  if (wantsJson(request)) return reply.code(status).send({ code: status === 500 ? 'internal_error' : error.code, message: text });
  return plain(reply, status, text);
}

/** The cart for a script: lines and totals, with each notice worded in the shopper's language. */
function bodyOf(result: CartResult, language: Language, messages: MessageCatalog): { readonly cart: unknown } {
  return { cart: { ...result.cart, notices: result.cart.notices.map((n) => ({ ...n, message: messageFor(messages, 'conflict', n.code, language) })) } };
}

type Action = (checkout: StorefrontCheckout, subdomain: string, token: string | undefined, fields: Fields) => Promise<CartResult>;

const ACTIONS: Readonly<Record<'add' | 'change' | 'update', Action>> = {
  add: (checkout, subdomain, token, fields) =>
    checkout.addToCart({
      subdomain,
      token,
      variantId: fields.first('id') ?? '',
      quantity: fields.has('quantity') ? integerOf(fields.first('quantity')) : 1,
      // The add-ons are option ids and the note is text: the names and the prices are the catalog's (ORD-1).
      addonOptionIds: [...fields.all('addons[]'), ...fields.all('addons')].filter((id) => id.trim() !== ''),
      note: fields.first('note'),
    }),
  change: (checkout, subdomain, token, fields) =>
    checkout.changeCart({
      subdomain,
      token,
      variantId: fields.first('id'),
      ...(fields.has('line') ? { line: integerOf(fields.first('line')) } : {}),
      quantity: integerOf(fields.first('quantity')),
    }),
  update: (checkout, subdomain, token, fields) =>
    checkout.updateCart({ subdomain, token, updates: (fields.all('updates[]').length > 0 ? fields.all('updates[]') : fields.all('updates')).map(integerOf) }),
};

/** The origin a cart change must come from: the address's own. A preview address keeps its cart apart from the store's (the cookie is host-only). */
function ownOrigin(urls: UrlConfig, host: { readonly kind: 'store'; readonly subdomain: string } | { readonly kind: 'preview'; readonly token: string; readonly subdomain: string }): string {
  return host.kind === 'store' ? storeOrigin(urls, host.subdomain) : previewOrigin(urls, host.token, host.subdomain);
}

function doorFor(deps: StorefrontCartDeps, action: keyof typeof ACTIONS): (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply> {
  return async (request, reply) => {
    const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
    if (host.kind !== 'store' && host.kind !== 'preview') return plain(reply, 404, 'Not found');
    // A cart changed from a page of another origin (another store included): refused. A preview address is its own origin.
    if (fromOtherSite(request, ownOrigin(deps.urls, host))) return plain(reply, 403, 'Forbidden');
    const fields = fieldsOf(request.body);
    try {
      const result = await ACTIONS[action](deps.checkout, host.subdomain, cookieValue(request.headers.cookie), fields);
      if (result.token !== undefined) reply.header('set-cookie', buildSetCookie({ kind: 'cart', name: 'cart', value: result.token, maxAgeSeconds: COOKIE_SECONDS }).value);
      if (wantsJson(request)) return reply.code(200).send(bodyOf(result, pickLanguage(request.headers['accept-language']), catalog));
      return reply.code(303).header('location', withLanguage(returnPath(fields.first('return_to'), '/cart'), languageChoice(fields.first('lang')))).send();
    } catch (error) {
      if (isAppError(error)) return refuse(request, reply, error);
      request.log.error({ err: error }, 'checkout.cart.unhandled');
      return plain(reply, 500, 'Internal error');
    }
  };
}

export function storefrontCartRoutes(deps: StorefrontCartDeps): FastifyPluginAsync {
  return async (app: FastifyInstance): Promise<void> => {
    app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: BODY_LIMIT_BYTES }, (_request, body, done) => {
      const parsed = new Map<string, string[]>();
      for (const [key, value] of new URLSearchParams(typeof body === 'string' ? body : '')) parsed.set(key, [...(parsed.get(key) ?? []), value]);
      done(null, Object.fromEntries(parsed));
    });

    app.addHook('onSend', async (_request, reply, payload) => {
      reply.header('cache-control', 'no-store');
      setStorefrontHeaders(reply, deps.urls);
      return payload;
    });

    app.post('/cart/add', { bodyLimit: BODY_LIMIT_BYTES }, doorFor(deps, 'add'));
    app.post('/cart/change', { bodyLimit: BODY_LIMIT_BYTES }, doorFor(deps, 'change'));
    app.post('/cart/update', { bodyLimit: BODY_LIMIT_BYTES }, doorFor(deps, 'update'));

    // The phone or e-mail a shopper leaves so the store can remind them (spec 18.6). Same rules as the other cart doors: the store's own
    // origin only, and a cart that exists.
    app.post('/cart/contact', { bodyLimit: BODY_LIMIT_BYTES }, async (request, reply) => {
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store' && host.kind !== 'preview') return plain(reply, 404, 'Not found');
      if (fromOtherSite(request, ownOrigin(deps.urls, host))) return plain(reply, 403, 'Forbidden');
      const fields = fieldsOf(request.body);
      try {
        await deps.checkout.saveCartContact({ subdomain: host.subdomain, token: cookieValue(request.headers.cookie), phone: fields.first('phone'), email: fields.first('email') });
        if (wantsJson(request)) return reply.code(200).send({ ok: true });
        return reply.code(303).header('location', withLanguage(returnPath(fields.first('return_to'), '/cart'), languageChoice(fields.first('lang')))).send();
      } catch (error) {
        if (isAppError(error)) return refuse(request, reply, error);
        request.log.error({ err: error }, 'checkout.cart.unhandled');
        return plain(reply, 500, 'Internal error');
      }
    });

    // The link in the merchant's reminder: puts the lines of an abandoned cart into this visitor's cart and sends them to it.
    app.get('/cart/recover/:token', async (request, reply) => {
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store' && host.kind !== 'preview') return plain(reply, 404, 'Not found');
      const recovery = typeof request.params === 'object' && request.params !== null && 'token' in request.params && typeof request.params.token === 'string' ? request.params.token : '';
      try {
        const result = await deps.checkout.recoverCart({ subdomain: host.subdomain, token: cookieValue(request.headers.cookie), recovery });
        if (result.token !== undefined) reply.header('set-cookie', buildSetCookie({ kind: 'cart', name: 'cart', value: result.token, maxAgeSeconds: COOKIE_SECONDS }).value);
        return reply.code(303).header('location', '/cart').send();
      } catch (error) {
        if (isAppError(error)) return refuse(request, reply, error);
        request.log.error({ err: error }, 'checkout.cart.unhandled');
        return plain(reply, 500, 'Internal error');
      }
    });

    app.get('/cart.json', async (request, reply) => {
      const host = classifyHost(normalizeHostHeader(request.headers.host), deps.urls);
      if (host.kind !== 'store' && host.kind !== 'preview') return plain(reply, 404, 'Not found');
      try {
        const result = await deps.checkout.readCart({ subdomain: host.subdomain, token: cookieValue(request.headers.cookie) });
        if (result.token !== undefined) reply.header('set-cookie', buildSetCookie({ kind: 'cart', name: 'cart', value: result.token, maxAgeSeconds: COOKIE_SECONDS }).value);
        return reply.code(200).send(bodyOf(result, pickLanguage(request.headers['accept-language']), catalog));
      } catch (error) {
        if (isAppError(error)) return refuse(request, reply, error);
        request.log.error({ err: error }, 'checkout.cart.unhandled');
        return plain(reply, 500, 'Internal error');
      }
    });
  };
}
