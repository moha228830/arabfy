// Route coverage (spec 5): every route the real program declares is a route the generated tests ask
// (test/support/module-routes.ts), and the list holds no route the program has stopped declaring. The program
// is booted whole, so a feature wired in main.ts and forgotten in the list fails here, not in production.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFixture, routeKey } from '../support/http-fixture.ts';
import { MODULE_ROUTE_PLUGINS } from '../support/module-routes.ts';
import { bootProgram, type Program } from '../security/program-kit.ts';

/** Routes the generated tests leave out on purpose: each is asked by its own test, named beside it. */
const ASKED_ELSEWHERE: ReadonlySet<string> = new Set<string>([]);

/** The template start and the service requests (compatRoutes' `start`): declared only when the studio is configured, which this boot is not. */
const ONLY_WITH_STUDIO: ReadonlySet<string> = new Set(['GET /api/sanono/:id', 'POST /api/sanono/:id/start', 'POST /api/service-requests', 'POST /api/service-requests/upload']);

let program: Program;
let listed: ReadonlySet<string>;
beforeAll(async () => {
  program = await bootProgram({ scheme: 'https' });
  const fx = await createFixture({ bare: true, extra: MODULE_ROUTE_PLUGINS });
  listed = new Set(fx.routes().map(routeKey));
  await fx.server.close();
});
afterAll(async () => {
  await program.stop();
});

describe('route coverage', () => {
  it('lists every route the program declares', () => {
    const missing = program.app.routes().filter((r) => r.access.kind !== 'public' && !listed.has(routeKey(r)) && !ASKED_ELSEWHERE.has(routeKey(r))).map((r) => `${routeKey(r)} [${r.access.kind}]`);
    expect(missing).toEqual([]);
  });

  it('lists no route the program no longer declares', () => {
    const declared = new Set(program.app.routes().map(routeKey));
    expect([...listed].filter((key) => !declared.has(key) && !ONLY_WITH_STUDIO.has(key))).toEqual([]);
  });
});
