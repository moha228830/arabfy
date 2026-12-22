// A section's schema words (name, block names, labels, info, option labels) may be a string or
// { ar, en }: the gate accepts both and the renderer draws the section either way.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createGateDeps, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { baseTheme, codesOf, failedWithoutBrowser, noBrowser, outcomeOf, replaceIn } from './fixtures/gate/helpers.ts';

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2 });
  await pool.ready();
}, 60_000);
afterAll(async () => {
  await pool.close();
});

const NAME = '"name": { "ar": "الواجهة الرئيسية", "en": "Hero" },';

describe('schema words as { ar, en }', () => {
  it('a section named { ar, en } passes the gate and renders', async () => {
    const theme = replaceIn(await baseTheme(), 'sections/hero.liquid', NAME, '"name": { "ar": "اسم آخر", "en": "Other" },');
    const result = await runGate(theme, createGateDeps({ renderer: pool, browser: noBrowser }));
    expect(codesOf(result, 'b4')).toEqual([]);
    expect(outcomeOf(result, 'b4')).toBe('pass');
    expect(outcomeOf(result, 'b5')).toBe('pass');
    expect(failedWithoutBrowser(result)).toEqual([]);
  });

  it('a section named with an object that has no words is still refused', async () => {
    const theme = replaceIn(await baseTheme(), 'sections/hero.liquid', NAME, '"name": { "ar": "", "en": "" },');
    const result = await runGate(theme, createGateDeps({ renderer: pool, browser: noBrowser }));
    expect(codesOf(result, 'b4')).toEqual(['b4.schema_invalid']);
  });
});
