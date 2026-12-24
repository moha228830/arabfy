// Audit 26: the page's first calls (`/api/me`, `/api/points`, `/api/pricing`, the project list) were slow under
// load. The cost of a call is its round trips to Postgres, so each is counted here, on the real database, and
// bounded; and the project list must cost the same for one store as for several (no query for each store).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countStatements } from '../support/query-counter.ts';
import { pick, startStudioRig, type Merchant, type StudioRig } from '../ui/studio-rig.ts';
import { createFakeBuildEngine } from '../../src/modules/studio/infra/engine/fake/fake-engine.ts';

let rig: StudioRig;
let merchant: Merchant;

beforeAll(async () => {
  // The runner's own polling is not the request's: it is asked to sleep while the requests are counted.
  rig = await startStudioRig({ engine: createFakeBuildEngine([{ do: 'finish', summary: 'nothing' }]), runner: { pollMs: 3_600_000, heartbeatMs: 3_600_000 } });
  merchant = await rig.merchant('queries@example.com');
}, 120_000);

afterAll(async () => {
  await rig?.close();
});

/** The statements one request sends to Postgres (a transaction is BEGIN, its work, COMMIT: each counts). */
async function statementsOf(method: string, path: string): Promise<readonly string[]> {
  await new Promise((resolve) => setTimeout(resolve, 300));
  const { result, statements } = await countStatements(() => rig.api(merchant, method, path));
  expect(result.status, path).toBeLessThan(400);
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
