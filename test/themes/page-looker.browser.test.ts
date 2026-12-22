// The model's eyes in a real browser (spec 11.8, DSN-8): the theme drawn on the data and photographed at two widths.
// The sample store stands in for a merchant's store (its pages draw the same way); the studio's door, ledger and
// limits are proved in test/studio/look-at-pages.test.ts with a fake looker.
import sharp from 'sharp';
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

const MEDIA_ORIGIN = 'https://media.example.test';
const STORE = '0192f0a0-0000-7000-8000-0000000000aa';
const OTHER_STORE = '0192f0a0-0000-7000-8000-0000000000bb';
const PICTURE = '0192f0a0-0000-7000-8000-0000000000cc';

/** How much of a JPEG is magenta (the colour of the store's picture in these tests). */
async function magentaShare(jpeg: Uint8Array): Promise<number> {
  const { data, info } = await sharp(jpeg).raw().toBuffer({ resolveWithObject: true });
  let hits = 0;
  for (let i = 0; i < data.length; i += info.channels) if ((data[i] ?? 0) > 200 && (data[i + 1] ?? 255) < 90 && (data[i + 2] ?? 0) > 200) hits += 1;
  return hits / (info.width * info.height);
}

/** The home page with a full-width picture from the media host first thing in the hero. */
async function themeWithPicture(address: string) {
  return edit(await baseTheme(), { set: { 'sections/hero.liquid': `<img src="${address}" alt="" width="1440" height="300" style="display:block;width:100%;height:300px;object-fit:cover">\n${(await baseTheme()).files['sections/hero.liquid'] ?? ''}` } });
}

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

const png = (): Promise<Buffer> => sharp({ create: { width: 200, height: 200, channels: 3, background: '#ff00ff' } }).png().toBuffer();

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

  describe('the store\'s media in a look', () => {

    it('draws the store\'s own picture from the media port (bytes never fetched), so the page is not a field of grey boxes', async () => {
      const bytes = await png();
      const asked: string[] = [];
      const read = (storeId: string, mediaId: string) => {
        asked.push(`${storeId}/${mediaId}`);
        return Promise.resolve({ bytes, contentType: 'image/png' });
      };
      const theme = await themeWithPicture(`${MEDIA_ORIGIN}/${STORE}/${PICTURE}.png`);
      const looker = createPageLooker({ renderer, data: () => SAMPLE, media: { origin: MEDIA_ORIGIN, read } });
      const shots = shotsOf(await looker.look({ storeId: STORE, files: theme.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));
      expect(asked).toContain(`${STORE}/${PICTURE}`);
      expect(await magentaShare(shots[0]?.bytes ?? new Uint8Array())).toBeGreaterThan(0.08);
    }, 120_000);

    it('shows nothing of it when the port has no such picture, and asks the port for no other store\'s picture', async () => {
      const asked: string[] = [];
      const read = (storeId: string, mediaId: string) => {
        asked.push(`${storeId}/${mediaId}`);
        return Promise.resolve(undefined);
      };
      const theirs = await themeWithPicture(`${MEDIA_ORIGIN}/${OTHER_STORE}/${PICTURE}.png`);
      const looker = createPageLooker({ renderer, data: () => SAMPLE, media: { origin: MEDIA_ORIGIN, read } });
      const shots = shotsOf(await looker.look({ storeId: STORE, files: theirs.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));
      expect(asked).toEqual([]);
      expect(await magentaShare(shots[0]?.bytes ?? new Uint8Array())).toBeLessThan(0.001);

      const mine = await themeWithPicture(`${MEDIA_ORIGIN}/${STORE}/${PICTURE}.png`);
      const empty = shotsOf(await looker.look({ storeId: STORE, files: mine.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));
      expect([...new Set(asked)]).toEqual([`${STORE}/${PICTURE}`]);
      expect(await magentaShare(empty[0]?.bytes ?? new Uint8Array())).toBeLessThan(0.001);
    }, 120_000);

    it('reaches no other host: a picture from anywhere else, or from the media host without a port, is not drawn', async () => {
      const bytes = await png();
      const read = (): Promise<{ bytes: Uint8Array; contentType: string }> => Promise.resolve({ bytes, contentType: 'image/png' });
      const elsewhere = await themeWithPicture(`https://cdn.example.test/${STORE}/${PICTURE}.png`);
      const looker = createPageLooker({ renderer, data: () => SAMPLE, media: { origin: MEDIA_ORIGIN, read } });
      const a = shotsOf(await looker.look({ storeId: STORE, files: elsewhere.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));
      expect(await magentaShare(a[0]?.bytes ?? new Uint8Array())).toBeLessThan(0.001);
      const mediaHost = await themeWithPicture(`${MEDIA_ORIGIN}/${STORE}/${PICTURE}.png`);
      const noPort = createPageLooker({ renderer, data: () => SAMPLE });
      const b = shotsOf(await noPort.look({ storeId: STORE, files: mediaHost.files, binaryContents: undefined, signal: AbortSignal.timeout(90_000) }));
      expect(await magentaShare(b[0]?.bytes ?? new Uint8Array())).toBeLessThan(0.001);
    }, 120_000);
  });
});
