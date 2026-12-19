// /api/projects*: the page's project list and the actions of its menus. A project
// is a store. The routes are principal-level (the actor in the store is looked up
// by the adapter, and anything that is not the caller's answers «no such project»,
// the one sentence nobel gives for both).
import { z } from 'zod';
import type { RouteScope } from '../../../kernel/http/routes.ts';
import { parseInput } from '../../../kernel/http/validate.ts';
import type { CompatDeps } from '../application/deps.ts';
import * as projects from '../application/projects.ts';
import { answering } from './refusals.ts';

const IdParams = z.object({ id: z.string() });
const SlugQuery = z.object({ name: z.string().optional() });
const CREATED = 201;

export function projectRoutes(routes: RouteScope, deps: CompatDeps): void {
  routes.get('/api/projects', { kind: 'principal' }, ({ reply, principal }) =>
    answering(reply, () => projects.listProjects(deps, principal)),
  );
  routes.post('/api/projects', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => projects.createProject(deps, principal, request.body), CREATED),
  );
  routes.post('/api/projects/:id/open', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => projects.openProject(deps, principal, parseInput(IdParams, request.params).id)),
  );
  routes.post('/api/projects/:id/rename', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => projects.renameProject(deps, principal, parseInput(IdParams, request.params).id, request.body)),
  );
  routes.post('/api/projects/:id/star', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => projects.starProject(deps, principal, parseInput(IdParams, request.params).id, request.body)),
  );
  routes.delete('/api/projects/:id/delete', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => projects.deleteProject(deps, principal, parseInput(IdParams, request.params).id)),
  );
  routes.get('/api/projects/:id/slug', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () =>
      projects.checkSlug(deps, principal, parseInput(IdParams, request.params).id, parseInput(SlugQuery, request.query).name),
    ),
  );
  routes.post('/api/projects/:id/slug', { kind: 'principal' }, ({ request, reply, principal }) =>
    answering(reply, () => projects.claimSlug(deps, principal, parseInput(IdParams, request.params).id, request.body)),
  );
}
