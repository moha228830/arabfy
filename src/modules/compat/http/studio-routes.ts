// The editor's routes (spec 13.3): the request box, the files, the stop button, `/state`, the
// versions and publishing, the AI balance and the model tiers. Each is principal-level: the
// store is found from the account by the use case, and anything that is not the caller's
// answers «no such project». The live stream is its own file (it is not answered, it is held).
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import type { RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import * as build from '../application/build.ts';
import type { CompatDeps } from '../application/deps.ts';
import * as points from '../application/points.ts';
import { readState } from '../application/state.ts';
import { chooseTier } from '../application/points.ts';
import { actorOf } from '../application/studio-access.ts';
import * as versions from '../application/versions.ts';
import { answering } from './refusals.ts';

const IdParams = z.object({ id: z.string() });
const FileQuery = z.object({ name: z.string().optional(), id: z.string().optional() });
const StatementQuery = z.object({ before: z.coerce.number().int().min(0).max(1_000_000).optional() });
const ACCEPTED = 202;
const UPLOAD_LIMIT_BYTES = 21 * 1024 * 1024;

/** The documents a merchant attaches (the pictures and `octet-stream` are the media module's parsers). Called once, before the server is ready. */
export function installAttachmentBody(app: FastifyInstance): void {
  app.addContentTypeParser(
    [
      'application/pdf',
      'text/plain',
      'text/csv',
      'text/markdown',
      'application/zip',
      'application/msword',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ],
    { parseAs: 'buffer' },
    (_request, body, done) => {
      done(null, body);
    },
  );
}

const idOf = (request: { params: unknown }): string => parseInput(IdParams, request.params).id;

export function studioRoutes(routes: RouteScope, deps: CompatDeps): void {
  const signedIn = { kind: 'principal' } as const;

  routes.post('/api/projects/:id/prompt', signedIn, ({ request, reply, principal }) =>
    answering(reply, async () => (await build.sendPrompt(deps, principal, idOf(request), request.body)).body, ACCEPTED),
  );
  routes.post(
    '/api/projects/:id/attachments',
    signedIn,
    ({ request, reply, principal }) =>
      answering(reply, () => build.attachFile(deps, principal, idOf(request), parseInput(FileQuery, request.query).name, request.body)),
    { bodyLimit: UPLOAD_LIMIT_BYTES },
  );
  routes.get('/api/projects/:id/attachments', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => build.listFiles(deps, principal, idOf(request))),
  );
  routes.delete('/api/projects/:id/attachments', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => build.detachFile(deps, principal, idOf(request), parseInput(FileQuery, request.query).id)),
  );
  routes.post('/api/projects/:id/stop', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => build.stopBuild(deps, principal, idOf(request))),
  );
  routes.get('/api/projects/:id/state', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => readState(deps, principal, idOf(request))),
  );
  routes.get('/api/projects/:id/versions', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => versions.listVersions(deps, principal, idOf(request))),
  );
  routes.post('/api/projects/:id/revert', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => versions.revertVersion(deps, principal, idOf(request), request.body)),
  );
  routes.post('/api/projects/:id/publish', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => versions.publishDraft(deps, principal, idOf(request))),
  );
  routes.put('/api/projects/:id/tier', signedIn, ({ request, reply, principal }) =>
    answering(reply, async () => {
      const actor = await actorOf(deps, principal, idOf(request));
      return await chooseTier(deps, actor.storeId, request.body);
    }),
  );
  // The publish steps keep their choice with the server before the review. Arabfy has one hosting and one address, so there is nothing to keep: no launch is ever pending.
  for (const register of [routes.get, routes.put]) {
    register.call(routes, '/api/projects/:id/launch', signedIn, ({ request, reply, principal }) =>
      answering(reply, async () => {
        await actorOf(deps, principal, idOf(request));
        return { launch: null };
      }),
    );
  }
  routes.get('/api/points', signedIn, ({ reply, principal }) => answering(reply, () => points.readPoints(deps, principal)));
  routes.get('/api/points/statement', signedIn, ({ request, reply, principal }) =>
    answering(reply, () => points.readStatement(deps, principal, parseInput(StatementQuery, request.query).before ?? 0)),
  );
  routes.get('/api/plans', signedIn, ({ reply }) => answering(reply, () => Promise.resolve(points.readPlans(deps))));
  routes.get('/api/model-tiers', signedIn, ({ reply }) => answering(reply, () => Promise.resolve(points.readTiers(deps))));
}
