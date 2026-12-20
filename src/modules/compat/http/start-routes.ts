// The routes of the page's three ways in that are not «describe it»: «ابدأ مع
// سنونو» (a ready theme), «اطلب موقعك» (the team builds it) and the page's own
// error reports. Declared with who may call them: the catalogue, the requests
// and the reports are open to a visitor (the front door draws them), starting a
// theme and reading one's own requests need a session.
import { z } from 'zod';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import { bearerOf } from '../application/input.ts';
import { clientErrorLine, CLIENT_ERROR_MAX_BYTES } from '../application/client-errors.ts';
import { catalogOf, themeCard } from '../application/sanono-catalog.ts';
import { startFromTheme } from '../application/sanono-start.ts';
import { myRequests, receiveUpload, submitRequest, whoAsked, MAX_LOGO_BYTES, MAX_VOICE_BYTES } from '../application/service-requests.ts';
import type { StartContext } from '../application/start-ports.ts';
import { answering } from './refusals.ts';

const IdParams = z.object({ id: z.string() });
const KindQuery = z.object({ kind: z.string().optional() });
const CREATED = 201;
const ACCEPTED = 202;
const CATALOGUE_CACHE = 'public, max-age=60';
/** The start form carries a logo of up to 1 MiB written in base64 (a third larger), beyond the server's default body limit. */
const START_BODY_BYTES = 2 * 1024 * 1024;

/** The types a recorded voice note or a logo arrives as: raw bytes, read whole (the image types are the media module's). */
export function installServiceUploadBody(app: FastifyInstance): void {
  app.addContentTypeParser(['audio/webm', 'audio/ogg', 'audio/mp4', 'video/webm', 'video/mp4'], { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });
}

function tokenOf(request: FastifyRequest): string | undefined {
  return bearerOf(request.headers.authorization);
}

function openTo(reply: FastifyReply): void {
  void reply.header('cache-control', CATALOGUE_CACHE);
}

export function startRoutes(routes: RouteScope, ctx: StartContext): void {
  routes.get('/api/sanono', { kind: 'public' }, ({ reply }) => {
    openTo(reply);
    return catalogOf(ctx.starters.list());
  });
  routes.get('/api/sanono/:id', { kind: 'public' }, ({ request, reply }) =>
    answering(reply, () => Promise.resolve({ theme: themeCard(ctx.starters.list(), parseInput(IdParams, request.params).id) })),
  );
  routes.post(
    '/api/sanono/:id/start',
    { kind: 'principal' },
    ({ request, reply, principal }) => answering(reply, () => startFromTheme(ctx, principal, parseInput(IdParams, request.params).id, request.body)),
    { bodyLimit: START_BODY_BYTES },
  );

  routes.post('/api/service-requests', { kind: 'public' }, ({ request, reply }) =>
    answering(
      reply,
      async () => submitRequest(ctx, await whoAsked(ctx, tokenOf(request)), request.ip, request.body),
      CREATED,
    ),
  );
  routes.post(
    '/api/service-requests/upload',
    { kind: 'public' },
    ({ request, reply }) =>
      answering(
        reply,
        async () => receiveUpload(ctx, await whoAsked(ctx, tokenOf(request)), request.ip, parseInput(KindQuery, request.query).kind, request.body),
        CREATED,
      ),
    { bodyLimit: Math.max(MAX_LOGO_BYTES, MAX_VOICE_BYTES) },
  );
  routes.get('/api/service-requests/mine', { kind: 'principal' }, ({ reply, principal }) => answering(reply, () => myRequests(ctx, principal)));

  routes.post(
    '/api/errors/client',
    { kind: 'public' },
    ({ request, reply }) =>
      answering(
        reply,
        async () => {
          const line = clientErrorLine(ctx.hits, request.ip, request.id, request.body);
          if (line !== undefined) request.log.warn({ pageError: line }, 'page.error');
          return { accepted: true };
        },
        ACCEPTED,
      ),
    { bodyLimit: CLIENT_ERROR_MAX_BYTES },
  );
}
