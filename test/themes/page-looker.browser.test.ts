// The model's eyes in a real browser (spec 11.8, DSN-8): the theme drawn on the data and photographed at two widths.
// The sample store stands in for a merchant's store (its pages draw the same way); the studio's door, ledger and
// limits are proved in test/studio/look-at-pages.test.ts with a fake looker.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DataSourceRef } from '../../src/modules/themes/domain/render-types.ts';
import { createSemaphore } from '../../src/modules/themes/infra/gate/semaphore.ts';
import { createPageLooker, type LookResult } from '../../src/modules/themes/infra/gate/page-looker.ts';
import { openStorefrontData } from '../../src/modules/themes/infra/data/open.ts';
import { baseTheme, browserTestRenderer, edit } from './fixtures/gate/helpers.ts';

const SAMPLE: DataSourceRef = { kind: 'sample' };

let renderer: ReturnType<typeof browserTestRenderer>;
beforeAll(() => {
  renderer = browserTestRenderer();
});
afterAll(async () => {
  await renderer.close();
});

/** The width and height a JPEG says it has (its start-of-frame marker). */
function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
  for (let i = 2; i + 9 < bytes.length; ) {
    if (bytes[i] !== 0xff) throw new Error('not a marker');
    const marker = bytes[i + 1] ?? 0;
    const length = ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: ((bytes[i + 5] ?? 0) << 8) | (bytes[i + 6] ?? 0), width: ((bytes[i + 7] ?? 0) << 8) | (bytes[i + 8] ?? 0) };
    }
    i += 2 + length;
  }
  throw new Error('no frame header');
}

const shotsOf = (result: LookResult): { label: string; bytes: Uint8Array }[] => {
  if (result.kind !== 'shots') throw new Error(`expected shots, got ${JSON.stringify(result)}`);
  return [...result.shots];
};

describe('DSN-8: the page looker', () => {
  it('photographs the home page and a product page at 1440 and 390: four small JPEGs, none taller than two screens', async () => {
    const theme = await baseTheme();
    const looker = createPageLooker({ renderer, data: () => SAMPLE });
    const shots = shotsOf(await looker.look({ storeId: 'any', files: theme.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));

    expect(shots.map((one) => one.label)).toEqual([
      'home page, desktop (1440 px wide)',
      'home page, phone (390 px wide)',
      'product page, desktop (1440 px wide)',
      'product page, phone (390 px wide)',
    ]);
    const sizes = shots.map((one) => jpegSize(one.bytes));
    expect(sizes.map((one) => one.width)).toEqual([1008, 390, 1008, 390]);
    for (const size of sizes) expect(size.height).toBeLessThanOrEqual(1688);
    const bytes = shots.map((one) => one.bytes.byteLength);
    console.info(`look sizes (bytes): ${bytes.join(', ')}; pixels: ${sizes.map((one) => `${String(one.width)}x${String(one.height)}`).join(', ')}`);
    expect(bytes.reduce((sum, one) => sum + one, 0)).toBeLessThan(400_000);
  }, 120_000);

  it('shows home only when the store has no products', async () => {
    const theme = await baseTheme();
    const looker = createPageLooker({
      renderer,
      data: () => SAMPLE,
      open: async (ref, locale) => {
        const real = await openStorefrontData(ref, locale);
        return { data: { ...real.data, allProducts: () => Promise.resolve({ items: [], total: 0, page: 1, pageSize: 1 }) }, close: () => real.close() };
      },
    });
    const shots = shotsOf(await looker.look({ storeId: 'any', files: theme.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));
    expect(shots.map((one) => one.label)).toEqual(['home page, desktop (1440 px wide)', 'home page, phone (390 px wide)']);
  }, 120_000);

  it('answers a theme that does not draw with the Liquid error, and takes no photograph', async () => {
    const theme = edit(await baseTheme(), { set: { 'sections/hero.liquid': "{% frobnicate %}\n" } });
    const looker = createPageLooker({ renderer, data: () => SAMPLE });
    const result = await looker.look({ storeId: 'any', files: theme.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) });
    expect(result.kind).toBe('render_error');
    expect(result.kind === 'render_error' && result.message).toMatch(/home page/u);
  }, 120_000);

  it('takes its turn on the semaphore it is given, and gives it back', async () => {
    const theme = await baseTheme();
    const semaphore = createSemaphore(1);
    const looker = createPageLooker({ renderer, data: () => SAMPLE, semaphore });
    const held = await semaphore.acquire();
    let done = false;
    const pending = looker.look({ storeId: 'any', files: theme.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }).then((result) => {
      done = true;
      return result;
    });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(done).toBe(false);
    expect(semaphore.stats().waiting).toBe(1);
    held();
    expect((await pending).kind).toBe('shots');
    expect(semaphore.stats()).toMatchObject({ running: 0, waiting: 0 });
  }, 120_000);
});
