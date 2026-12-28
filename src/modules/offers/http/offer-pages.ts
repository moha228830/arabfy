// The click that takes an offer (spec 18.15): a POST under the order's own page on the checkout host. The order's link
// is the credential; a post from another site is refused all the same.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import type { ShopperOffers } from '../application/shopper.ts';

export interface OfferPagesDeps {
  readonly offers: ShopperOffers;
  readonly onCheckoutHost: { readonly host: RegExp };
  readonly origin: string;
  /** The checkout host's own notice page for an error. */
  readonly problem: (request: FastifyRequest, reply: FastifyReply, error: unknown) => FastifyReply;
}

const param = (request: FastifyRequest, name: string): string => {
  const params: unknown = request.params;
  const value: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined;
  return typeof value === 'string' ? value : '';
};

export function offerPages(deps: OfferPagesDeps): FastifyPluginAsync {
  const { offers, onCheckoutHost, origin, problem } = deps;
  return async (app: FastifyInstance): Promise<void> => {
    // The button's form carries no field; the body is read and left.
    if (!app.hasContentTypeParser('application/x-www-form-urlencoded')) {
      app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 1024 }, (_request, _body, done) => done(null, undefined));
    }
    app.post('/o/:store/:token/offer', { constraints: onCheckoutHost, bodyLimit: 1024 }, async (request, reply) => {
      if (fromOtherSite(request, origin)) return reply.code(403).send();
      const subdomain = param(request, 'store');
      const token = param(request, 'token');
      try {
        const page = `/o/${encodeURIComponent(subdomain)}/${encodeURIComponent(token)}`;
        const accepted = await offers.accept({ subdomain, token, ip: request.ip, returnUrl: `${origin}${page}` });
        return await reply.header('cache-control', 'no-store').redirect(accepted.kind === 'redirect' ? accepted.url : page, 303);
      } catch (error) {
        return problem(request, reply, error);
      }
    });
  };
}
