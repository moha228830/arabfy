// Publish and rollback re-run b2, b3 and b6 on the current contract
// (spec §11.4) through the gate itself, not a copy of its rules.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateRecheck } from '../../src/modules/themes/application/gate/recheck.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { createGateDeps } from '../../src/modules/themes/infra/gate/index.ts';
import { baseTheme, noBrowser, prependTo } from './fixtures/gate/helpers.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createTestDatabase, type TestDatabase } from '../support/test-database.ts';
import { seedProduct, seedStore } from './db-seed.ts';

// The re-check renders on the store's own data, so the store must really
// exist: a store id that does not is an infrastructure failure, not a pass.
let td: TestDatabase;
let pool: RenderPool;
let store: string;
let previousDatabase: string | undefined;
beforeAll(async () => {
  td = await createTestDatabase();
  store = (await seedStore(td, 'recheck-shop')).id;
  await seedProduct(td, store, { handle: 'oud', titleAr: 'عود', titleEn: 'Oud' });
  previousDatabase = process.env['PGDATABASE'];
  process.env['PGDATABASE'] = td.name; // the render workers connect from the environment
  pool = createRenderPool({ size: 2 });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
  if (previousDatabase === undefined) delete process.env['PGDATABASE'];
  else process.env['PGDATABASE'] = previousDatabase;
  await td.drop();
});

function recheckFor(themes: Readonly<Record<string, GateInput>>) {
  return createGateRecheck({
    gate: createGateDeps({ renderer: pool, browser: noBrowser }),
    loadTheme: (storeId, versionId) => Promise.resolve(themes[`${storeId}/${versionId}`]),
  });
}

describe('the publish re-check', () => {
  it('passes a version the current gate accepts', async () => {
    const recheck = recheckFor({ [`${store}/v1`]: await baseTheme() });
    expect(await recheck({ storeId: store, versionId: 'v1', contractVersion: 1 })).toEqual({ passed: true });
  });

  it('is not a pass when the store data cannot be read', async () => {
    const recheck = recheckFor({ 'no-such-store/v1': await baseTheme() });
    const result = await recheck({ storeId: 'no-such-store', versionId: 'v1', contractVersion: 1 });
    expect(result).toMatchObject({ passed: false, problems: [{ code: 'infra.data_unavailable' }] });
  });

  it('refuses a version that now uses a tag outside the contract, naming the check', async () => {
    const theme = prependTo(await baseTheme(), 'sections/hero.liquid', "{% include 'x' %}");
    const result = await recheckFor({ [`${store}/v1`]: theme })({ storeId: store, versionId: 'v1', contractVersion: 1 });
    expect(result.passed).toBe(false);
    if (result.passed) return;
    expect(result.problems.some((p) => p.code.startsWith('b3.'))).toBe(true);
  });

  it('refuses a version whose files cannot be found', async () => {
    const result = await recheckFor({})({ storeId: 's', versionId: 'gone', contractVersion: 1 });
    expect(result).toMatchObject({ passed: false, problems: [{ code: 'gate.version_missing' }] });
  });
});
