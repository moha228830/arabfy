// Audit 26: the page's first calls (`/api/me`, `/api/points`, `/api/pricing`, the project list) were slow under
// load. The cost of a call is its round trips to Postgres, so each is counted here, on the real database, and
// bounded; and the project list must cost the same for one store as for several (no query for each store).
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pick, startStudioRig, type Merchant, type StudioRig } from '../ui/studio-rig.ts';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';

let rig: StudioRig;
let merchant: Merchant;
let statements: string[] = [];

beforeAll(async () => {
  // The runner's own polling is not the request's: it is asked to sleep while the requests are counted.
  rig = await startStudioRig({ engine: createFakeBuildEngine([{ do: 'finish', summary: 'nothing' }]), runner: { pollMs: 3_600_000, heartbeatMs: 3_600_000 } });
  merchant = await rig.merchant('queries@example.com');
}, 120_000);

afterAll(async () => {
  await rig?.close();
});

/** The text of a statement as the driver is given it: a string, or a config object with `text`. */
function textOf(first: unknown): string {
  if (typeof first === 'string') return first;
  const text: unknown = typeof first === 'object' && first !== null ? Reflect.get(first, 'text') : undefined;
  return typeof text === 'string' ? text : '';
}

/** The statements one request sends to Postgres (a transaction is BEGIN, its work, COMMIT: each counts). */
async function statementsOf(method: string, path: string): Promise<string[]> {
  const original: unknown = Reflect.get(pg.Client.prototype, 'query');
  if (typeof original !== 'function') throw new Error('the driver has no query');
  await new Promise((resolve) => setTimeout(resolve, 300));
  statements = [];
  Reflect.set(pg.Client.prototype, 'query', function counted(this: unknown, ...args: unknown[]): unknown {
    statements.push(textOf(args[0]));
    return Reflect.apply(original, this, args);
  });
  try {
    const answer = await rig.api(merchant, method, path);
    expect(answer.status, path).toBeLessThan(400);
  } finally {
    Reflect.set(pg.Client.prototype, 'query', original);
  }
  return statements;
}

const CALLS: readonly (readonly [string, string, number])[] = [
  ['GET', '/api/me', 8],
  ['GET', '/api/points', 7],
  ['GET', '/api/pricing', 0],
  ['GET', '/api/plans', 4],
  ['GET', '/api/model-tiers', 4],
  ['GET', '/api/projects', 12],
];

describe('the round trips of the page’s first calls', () => {
  for (const [method, path, bound] of CALLS) {
    it(`${method} ${path} sends at most ${String(bound)} statements`, async () => {
      expect((await statementsOf(method, path)).length).toBeLessThanOrEqual(bound);
    });
  }

  it('the project list costs the same for one store as for three', async () => {
    const one = (await statementsOf('GET', '/api/projects')).length;
    for (let n = 0; n < 2; n += 1) {
      const made = await rig.api(merchant, 'POST', '/api/projects', { name: `متجر ${String(n)}` });
      expect(pick(made.body, 'project', 'projectId'), 'a store was made').toBeDefined();
    }
    expect((await statementsOf('GET', '/api/projects')).length).toBe(one);
  });
});
