// The unsubscribe link of a campaign mail (spec 18.15, CNS-2) on the checkout host: the page asks with one button, and a
// mail provider's one-click POST (RFC 8058) is taken as it comes. The token is the whole credential, so no cross-site
// check: a one-click post has no page of ours behind it.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { CampaignStore } from '../application/ports.ts';
import type { CampaignsService } from '../application/service.ts';

export interface UnsubscribeFrame {
  languageOf(request: FastifyRequest): 'ar' | 'en';
  page(reply: FastifyReply, status: number, page: { readonly language: 'ar' | 'en'; readonly title: string; readonly store: CampaignStore | undefined; readonly body: string }): FastifyReply;
  say(code: string, language: 'ar' | 'en'): string;
  notFound(request: FastifyRequest, reply: FastifyReply): FastifyReply;
}

const param = (request: FastifyRequest, name: string): string => {
  const params: unknown = request.params;
  const value: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined;
  return typeof value === 'string' ? value : '';
};

export function unsubscribePages(deps: { readonly campaigns: CampaignsService; readonly frame: UnsubscribeFrame; readonly onCheckoutHost: { readonly host: RegExp } }): FastifyPluginAsync {
  const { campaigns, frame, onCheckoutHost } = deps;
  return async (app: FastifyInstance): Promise<void> => {
    // A one-click post may come as a urlencoded or multipart form; its words are not needed.
    for (const type of ['application/x-www-form-urlencoded', 'multipart/form-data']) {
      if (!app.hasContentTypeParser(type)) app.addContentTypeParser(type, { parseAs: 'buffer', bodyLimit: 4096 }, (_request, _body, done) => done(null, undefined));
    }
    app.get('/u/:store/:token', { constraints: onCheckoutHost }, async (request, reply) => {
      const language = frame.languageOf(request);
      const store = await campaigns.storeOf(param(request, 'store'));
      if (store === undefined) return frame.notFound(request, reply);
      const title = frame.say('campaigns.unsubscribe_title', language);
      const action = `/u/${store.subdomain}/${encodeURIComponent(param(request, 'token'))}?lang=${language}`;
      const body = `<h1>${title}</h1><p>${frame.say('campaigns.unsubscribe_ask', language)}</p><form method="post" action="${action}"><button type="submit">${frame.say('campaigns.unsubscribe_confirm', language)}</button></form>`;
      return frame.page(reply, 200, { language, title, store, body });
    });

    app.post('/u/:store/:token', { constraints: onCheckoutHost, bodyLimit: 4096 }, async (request, reply) => {
      const language = frame.languageOf(request);
      const store = await campaigns.unsubscribe(param(request, 'store'), param(request, 'token'));
      if (store === undefined) return frame.notFound(request, reply);
      const title = frame.say('campaigns.unsubscribe_title', language);
      return frame.page(reply, 200, { language, title, store, body: `<h1>${title}</h1><p role="status">${frame.say('campaigns.unsubscribe_done', language)}</p>` });
    });
  };
}
