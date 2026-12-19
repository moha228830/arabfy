// A data source that cannot open is reported as 'data', never as a theme
// error, so the gate does not blame a theme for a database outage.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeWithSection } from '../support/fake-storefront.ts';

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 1, dataModule: new URL('../support/failing-storefront.ts', import.meta.url) });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

describe('a data source failure', () => {
  it('is reported with kind data and the cause', async () => {
    const result = await pool.render(renderRequest(themeWithSection('ok')));
    expect(result).toMatchObject({ ok: false, failure: { kind: 'data', message: 'connection refused' } });
  });
});
