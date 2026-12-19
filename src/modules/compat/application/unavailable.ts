// The routes of compat-routes.md that Arabfy does not declare, each with why. A
// request for one is the kernel's 404 in `{ error }` (the page reads it as «not
// there»); the list is what makes that a decision and not an omission: a test
// holds every row of the generated table to being declared here or in the
// registry, and the same path in both is refused.
export type Why =
  /** Belongs to a later milestone: its page part is not drawn before then (spec 18, the milestone table). */
  | 'later'
  /** Hidden by the spec (13.2): the part of the page that calls it is not shown, or never reaches it. */
  | 'hidden'
  /** Cannot be declared: the page builds the path from a verb at run time. */
  | 'generic';

export interface Unavailable {
  readonly path: string;
  readonly why: Why;
}

function rows(why: Why, paths: readonly string[]): Unavailable[] {
  return paths.map((path) => ({ path, why }));
}

export const UNAVAILABLE: readonly Unavailable[] = [
  ...rows('generic', ['/api/:id/:id', '/api/projects/:id/:id']),
  ...rows('later', [
    '/api/projects/:id',
    '/api/projects/:id/attachments',
    '/api/projects/:id/events',
    '/api/projects/:id/prompt',
    '/api/projects/:id/publish',
    '/api/projects/:id/revert',
    '/api/projects/:id/state',
    '/api/projects/:id/stop',
    '/api/projects/:id/tier',
    '/api/projects/:id/unpublish',
    '/api/projects/:id/versions',
    '/api/projects/:id/identify',
    '/api/projects/:id/pause',
    '/api/projects/:id/restore',
    '/api/projects/:id/surface-check',
    '/api/points/statement',
    '/api/sanono/:id',
    '/api/service-requests',
    '/api/service-requests/upload',
  ]),
  ...rows('hidden', [
    '/api/auth/google/claim',
    '/api/auth/google/start',
    '/api/databases',
    '/api/domains',
    '/api/domains/:id',
    '/api/domains/contact',
    '/api/domains/orders/:id',
    '/api/domains/quote',
    '/api/domains/search',
    '/api/examples/:id',
    '/api/github/complete',
    '/api/github/install',
    '/api/github/link',
    '/api/github/repos',
    '/api/notifications/whatsapp/start',
    '/api/notifications/whatsapp/verify',
    '/api/points/checkout',
    '/api/projects/:id/backup',
    '/api/projects/:id/checkout',
    '/api/projects/:id/connect',
    '/api/projects/:id/data',
    '/api/projects/:id/dedicated',
    '/api/projects/:id/disconnect',
    '/api/projects/:id/domains',
    '/api/projects/:id/downgrade',
    '/api/projects/:id/file',
    '/api/projects/:id/files',
    '/api/projects/:id/launch',
    '/api/projects/:id/quote',
    '/api/projects/:id/rollback',
    '/api/projects/:id/seat',
    '/api/projects/:id/source',
    '/api/projects/:id/switch',
    '/api/projects/from-github',
    '/api/publication-reviews',
    '/api/purchase',
    '/api/server-monitor/:id',
    '/api/servers',
    '/api/servers/:id',
    '/api/servers/checkout',
    '/api/servers/quote',
  ]),
];
