// UI-5, the build-breaking half: every route the page calls (docs/spec/compat-routes.md,
// generated from nobel's page) is either declared in the registry or named in
// UNAVAILABLE with the reason it is not; never both, never neither. A request for
// a named-unavailable route is a 404 in nobel's {error} shape, never a 500 and
// never HTML.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UNAVAILABLE } from '../../src/modules/compat/index.ts';
import { createRig, errorOf, type Rig } from './kit.ts';

const TABLE = readFileSync(new URL('../../docs/spec/compat-routes.md', import.meta.url), 'utf8');
const PAGE_ROUTES = [...TABLE.matchAll(/^\| `(\/api\/[^`]+)` \|/gmu)].map((m) => m[1] ?? '');

let rig: Rig;
beforeAll(async () => {
  rig = await createRig();
});
afterAll(async () => {
  await rig.close();
});

const declared = (): Set<string> => new Set(rig.fx.routes().filter((r) => r.surface === 'api').map((r) => r.path));
const unavailable = (): Set<string> => new Set(UNAVAILABLE.map((u) => u.path));

describe('the 91 routes of compat-routes.md', () => {
  it('are all read from the table', () => {
    expect(PAGE_ROUTES).toHaveLength(91);
    expect(new Set(PAGE_ROUTES).size).toBe(91);
  });

  it('each is declared or named unavailable', () => {
    const answered = new Set([...declared(), ...unavailable()]);
    expect(PAGE_ROUTES.filter((path) => !answered.has(path))).toEqual([]);
  });

  it('none is both declared and unavailable', () => {
    const both = [...declared()].filter((path) => unavailable().has(path));
    expect(both).toEqual([]);
  });

  it('names no path the page does not call', () => {
    const known = new Set(PAGE_ROUTES);
    expect([...unavailable()].filter((path) => !known.has(path))).toEqual([]);
  });

  it('declares nothing under /api beyond the table, but the stream ticket the page will ask for', () => {
    const known = new Set([...PAGE_ROUTES, '/api/stream-ticket']);
    expect([...declared()].filter((path) => !known.has(path))).toEqual([]);
  });
});

describe('what is named unavailable', () => {
  it.each(UNAVAILABLE.map((u) => [u.path, u.why] as const))('%s (%s) is a 404 in the {error} shape', async (path) => {
    const url = path.replaceAll(':id', randomUUID());
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      const reply = await rig.request(method, url, method === 'POST' ? { body: {} } : {});
      expect([method, reply.status]).toEqual([method, 404]);
      expect(typeof errorOf(reply)).toBe('string');
    }
  });
});

describe('what is declared', () => {
  it('lives on the /api surface and asks who may call it', () => {
    for (const route of rig.fx.routes()) {
      expect(route.surface, route.key).toBe('api');
      expect(['public', 'principal'], route.key).toContain(route.access.kind);
    }
  });

  it('puts every door that makes a session or ends one on the public side, and every account route behind a session', () => {
    const kinds = Object.fromEntries(rig.fx.routes().map((r) => [r.key, r.access.kind]));
    for (const key of ['POST /api/auth/register', 'POST /api/auth/login', 'POST /api/auth/recover', 'POST /api/auth/logout', 'GET /api/auth/providers']) {
      expect(kinds[key], key).toBe('public');
    }
    for (const key of ['GET /api/me', 'GET /api/account/email', 'POST /api/account/email/start', 'POST /api/account/email/verify', 'POST /api/auth/codes', 'GET /api/projects', 'POST /api/projects', 'POST /api/stream-ticket']) {
      expect(kinds[key], key).toBe('principal');
    }
  });
});
