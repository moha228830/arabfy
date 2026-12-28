// The buyer's side of a review (spec 18.15): /r/:store/:order/:signature on the checkout host. The signature is the only
// credential, so a post needs no cookie; a post from another site is refused all the same.
import type { FastifyInstance, FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { isAppError } from '../../../kernel/errors.ts';
import { fromOtherSite } from '../../../kernel/http/same-origin.ts';
import type { LinkAddress, ReviewsService } from '../application/service.ts';
import type { ReviewStore } from '../application/ports.ts';
import { reviewBody, reviewPageTitle, type Language } from './review-page-html.ts';

/** How the checkout host draws and answers a page; the composition root supplies the host's own. */
export interface ReviewFrame {
  languageOf(request: FastifyRequest): Language;
  page(reply: FastifyReply, status: number, page: { readonly language: Language; readonly title: string; readonly store: ReviewStore | undefined; readonly body: string }): FastifyReply;
  problem(request: FastifyRequest, reply: FastifyReply, error: unknown): FastifyReply;
  sentence(error: { readonly kind: 'invalid' | 'conflict'; readonly code: string }, language: Language): string;
}

/** Three photos of 2 MiB and the words of one review. */
const BODY_LIMIT = 7 * 1024 * 1024;

const param = (request: FastifyRequest, name: string): string => {
  const params: unknown = request.params;
  const value: unknown = typeof params === 'object' && params !== null ? Reflect.get(params, name) : undefined;
  return typeof value === 'string' ? value : '';
};

async function formOf(body: unknown, contentType: string): Promise<FormData | undefined> {
  if (!Buffer.isBuffer(body)) return undefined;
  return new Response(new Uint8Array(body), { headers: { 'content-type': contentType } }).formData().catch(() => undefined);
}

const addressOf = (request: FastifyRequest): LinkAddress => ({ subdomain: param(request, 'store'), orderId: param(request, 'order'), signature: param(request, 'signature') });

export function reviewPages(deps: { readonly reviews: ReviewsService; readonly frame: ReviewFrame; readonly onCheckoutHost: { readonly host: RegExp }; readonly origin: string }): FastifyPluginAsync {
  const { reviews, frame, onCheckoutHost, origin } = deps;

  async function show(request: FastifyRequest, reply: FastifyReply, status: number, notice: { readonly sent?: 'approved' | 'pending'; readonly error?: string }): Promise<FastifyReply> {
    const link = addressOf(request);
    const page = await reviews.open(link);
    const language = frame.languageOf(request);
    const path = `/r/${link.subdomain}/${link.orderId}/${link.signature}?lang=${language}`;
    return frame.page(reply, status, { language, title: reviewPageTitle(language), store: page.store, body: reviewBody(page, language, path, notice) });
  }

  return async (app: FastifyInstance): Promise<void> => {
    app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: BODY_LIMIT }, (_request, body, done) => done(null, body));

    app.get('/r/:store/:order/:signature', { constraints: onCheckoutHost }, async (request, reply) => {
      try {
        return await show(request, reply, 200, {});
      } catch (error) {
        return frame.problem(request, reply, error);
      }
    });

    app.post('/r/:store/:order/:signature', { constraints: onCheckoutHost, bodyLimit: BODY_LIMIT }, async (request, reply) => {
      if (fromOtherSite(request, origin)) return reply.code(403).send();
      try {
        const form = await formOf(request.body, request.headers['content-type'] ?? '');
        const text = (name: string): string => {
          const value = form?.get(name);
          return typeof value === 'string' ? value : '';
        };
        const files: { filename: string; contentType: string; bytes: Uint8Array }[] = [];
        for (const part of form?.getAll('photo') ?? []) {
          // A file field left empty arrives as an empty file.
          if (typeof part === 'string' || part.size === 0) continue;
          files.push({ filename: part.name, contentType: part.type, bytes: new Uint8Array(await part.arrayBuffer()) });
        }
        const sent = await reviews.submit({ ...addressOf(request), lineId: text('line'), rating: text('rating'), title: text('title'), body: text('body'), nameMode: text('name_mode') === 'verified' ? 'verified' : 'name', files });
        return await show(request, reply, 200, { sent: sent.status === 'approved' ? 'approved' : 'pending' });
      } catch (error) {
        // What the buyer can put right is said on the page; a bad link is the same notice for every reason.
        if (isAppError(error) && (error.kind === 'invalid' || error.kind === 'conflict')) {
          try {
            return await show(request, reply, error.kind === 'invalid' ? 400 : 409, { error: frame.sentence({ kind: error.kind, code: error.code }, frame.languageOf(request)) });
          } catch (again) {
            return frame.problem(request, reply, again);
          }
        }
        return frame.problem(request, reply, error);
      }
    });
  };
}
