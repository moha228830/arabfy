// Audit item 20: each ready theme's card has a real picture. The catalogue says `hasPreview` for exactly the themes that
// have one, the page's address for it answers a small WebP, and the frame the page opens for «معاينة» shows the same picture.
import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { catalogOf } from '../../src/modules/compat/application/sanono-catalog.ts';
import { starterPreviews } from '../../src/modules/compat/http/routes.ts';
import { presetCard, STARTER_THEMES } from '../../src/modules/themes/index.ts';
import { loadPresets } from '../../src/modules/themes/infra/presets/folder-presets.ts';
import { createFixture } from '../support/http-fixture.ts';

const DIR = fileURLToPath(new URL('../../themes/_previews/', import.meta.url));
const MAX_BYTES = 120 * 1024;
// The six presets a new store is offered, and the three folders stores from before them still wear.
const PRESETS = await loadPresets({ themesDir: fileURLToPath(new URL('../../themes/', import.meta.url)) });
const IDS = [...new Set([...STARTER_THEMES.map((s) => s.id), ...PRESETS.list().map((preset) => preset.id)])];

async function withServer<T>(run: (get: (url: string) => Promise<{ statusCode: number; headers: Record<string, unknown>; rawPayload: Buffer; body: string }>) => Promise<T>): Promise<T> {
  const fx = await createFixture({ bare: true, extra: [starterPreviews({ dir: DIR, ids: IDS })] });
  try {
    return await run((url) => fx.server.app.inject({ method: 'GET', url }));
  } finally {
    await fx.server.close();
  }
}

describe('the pictures', () => {
  it('exist for every ready theme, in both languages, as WebP of at most 120 KB and the card\'s 960 by 600', async () => {
    expect((await readdir(DIR)).toSorted()).toEqual([...IDS].toSorted());
    for (const id of IDS) {
      for (const language of ['ar', 'en']) {
        const path = join(DIR, id, `shot-${language}.webp`);
        expect((await stat(path)).size, path).toBeLessThanOrEqual(MAX_BYTES);
        const meta = await sharp(path).metadata();
        expect([meta.format, meta.width, meta.height], path).toEqual(['webp', 960, 600]);
      }
    }
  });
});

describe('the catalogue', () => {
  it('says hasPreview for the themes that have a picture, and for no other', () => {
    const { previewPath: _none, ...first } = STARTER_THEMES[0]!;
    const cards = catalogOf([...STARTER_THEMES, ...PRESETS.list().map(presetCard), { ...first, id: 'bare' }]).sections.flatMap((section) => section.themes);
    expect(cards.filter((card) => card.hasPreview).map((card) => card.id).toSorted()).toEqual([...IDS].toSorted());
    expect(cards.find((card) => card.id === 'bare')?.hasPreview).toBe(false);
  });
});

describe('the addresses', () => {
  it.each(['ar', 'en'])('serve each theme\'s picture (%s) the way the page asks for it', async (language) => {
    await withServer(async (get) => {
      for (const id of IDS) {
        const reply = await get(`/example-previews/${id}/1/shot-${language}.webp`);
        expect(reply.statusCode, id).toBe(200);
        expect(reply.headers['content-type']).toBe('image/webp');
        expect(reply.rawPayload.byteLength).toBeLessThanOrEqual(MAX_BYTES);
        expect(reply.rawPayload.subarray(8, 12).toString('latin1')).toBe('WEBP');
      }
    });
  });

  it('answer nothing for a theme that is not on the list', async () => {
    await withServer(async (get) => {
      for (const url of ['/example-previews/nope/1/shot-ar.webp', '/example-previews/base/1/shot-fr.webp', '/example-previews/../base/1/shot-ar.webp']) expect((await get(url)).statusCode, url).toBe(404);
    });
  });

  it('give the frame of «معاينة» the same picture, in the page\'s language', async () => {
    await withServer(async (get) => {
      const ar = await get('/example-previews/base/1/');
      expect(ar.statusCode).toBe(200);
      expect(ar.body).toContain('src="/example-previews/base/1/shot-ar.webp"');
      expect(String(ar.headers['content-security-policy'])).toContain("default-src 'none'");
      expect((await get('/example-previews/base/1/?lang=en')).body).toContain('shot-en.webp');
    });
  });
});

const imageOf = (card: { exampleId: string; version: number }, language: 'ar' | 'en'): string => `/example-previews/${card.exampleId}/${String(card.version)}/shot-${language}.webp`;

describe('no two cards of a tab share a picture (audit item 3)', () => {
  it('gives every card of every tab its own picture address, in both languages', () => {
    for (const section of catalogOf(STARTER_THEMES).sections) {
      for (const language of ['ar', 'en'] as const) {
        const addresses = section.themes.filter((card) => card.hasPreview).map((card) => imageOf(card, language));
        expect(new Set(addresses).size, `${section.id} ${language}`).toBe(addresses.length);
      }
    }
  });

  it('is not undone by two starters whose files are the same picture: each starter\'s WebP is its own bytes', async () => {
    for (const language of ['ar', 'en']) {
      const seen = new Map<string, string>();
      for (const id of IDS) {
        const bytes = await readFile(join(DIR, id, `shot-${language}.webp`));
        const hash = createHash('sha256').update(bytes).digest('hex');
        expect(seen.get(hash), `${id} (${language}) is the same picture as ${seen.get(hash) ?? ''}`).toBeUndefined();
        seen.set(hash, id);
      }
    }
  });
});
