// PXL (spec 18.16): what a merchant may type. The ID is matched against the provider's shape and nothing else is accepted,
// so no script of the merchant's ever reaches a page.
import { describe, expect, it } from 'vitest';
import { PIXEL_APPS } from '../../src/apps/catalogue.ts';
import { manifestProblems } from '../../src/modules/apps/index.ts';

const GOOD: Record<string, readonly string[]> = {
  meta_pixel: ['300000000000003'],
  tiktok_pixel: ['C4ABCDEFGHIJKLMNOP12'],
  snap_pixel: ['11111111-2222-4333-8444-555555555555'],
  google_tag: ['G-ABC123DEF4', 'AW-1234567890'],
};
const BAD = ['', ' 300000000000003', '123', '<script>alert(1)</script>', "G-ABC123'onerror=", '300000000000003&x=1', 'UA-12345-1', 'G-abc123def4', 'https://example.com/x.js'];

describe('PXL: the pixel manifests', () => {
  it('are four tracking apps that take one ID of a strict shape and refuse anything else', () => {
    expect(PIXEL_APPS.map((a) => a.manifest.id)).toEqual(['meta_pixel', 'tiktok_pixel', 'snap_pixel', 'google_tag']);
    for (const app of PIXEL_APPS) {
      expect(manifestProblems(app.manifest), app.manifest.id).toEqual([]);
      expect(app.manifest.kind).toBe('tracking');
      const id = app.manifest.fields.find((f) => f.key === app.idField);
      expect(id?.required).toBe(true);
      const pattern = new RegExp(id?.pattern ?? '(?!)', 'u');
      for (const good of GOOD[app.manifest.id] ?? []) expect(pattern.test(good), good).toBe(true);
      for (const bad of BAD) expect(pattern.test(bad), `${app.manifest.id} ${bad}`).toBe(false);
      expect(app.manifest.countries).toEqual(['EG', 'SA']);
    }
  });
});
