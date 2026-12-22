// What publishing the working draft would change, as the merchant is shown it before he approves (spec 11.4.1,
// the approval window): sections added, removed, moved, hidden or shown, the settings whose values differ, and the
// pictures the draft has that the live version does not. Pure: two versions' files in, a summary out.
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { summarizeChanges } from '../../../src/modules/themes/domain/editor/changes.ts';
import type { ThemeSource } from '../../../src/modules/themes/domain/render-types.ts';
import { THEME } from './fixture.ts';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

function withIndex(index: object, over: ThemeSource = {}): ThemeSource {
  return { ...THEME, ...over, 'templates/index.json': JSON.stringify(index) };
}
const INDEX = z.object({ sections: z.record(z.string(), z.unknown()), order: z.array(z.string()) }).parse(JSON.parse(THEME['templates/index.json'] ?? '{}'));
const summary = (before: ThemeSource | undefined, after: ThemeSource, pictures: { before?: Record<string, Uint8Array>; after?: Record<string, Uint8Array> } = {}) =>
  summarizeChanges({ files: before, binaries: pictures.before ?? {} }, { files: after, binaries: pictures.after ?? {} });

describe('summarizeChanges', () => {
  it('says nothing changed for the same version', () => {
    const result = summary(THEME, THEME);
    expect(result.changed).toBe(false);
    expect(result.settings.count).toBe(0);
    expect(result.sections.added).toEqual([]);
    expect(result.images.added).toEqual([]);
  });

  it('names a section added to a page and one taken away, with its name in both languages', () => {
    const after = withIndex({ sections: { ...INDEX.sections, second: { type: 'faq', settings: {} }, faq: undefined }, order: ['hero', 'second', 'extra'] });
    const result = summary(THEME, after);
    expect(result.sections.added.map((s) => [s.template, s.id, s.name.en])).toEqual([['index', 'second', 'FAQ']]);
    expect(result.sections.removed.map((s) => [s.template, s.id, s.name.en])).toEqual([['index', 'faq', 'FAQ']]);
    expect(result.changed).toBe(true);
  });

  it('names sections that were hidden and shown, and a page whose kept sections changed their order', () => {
    const sections = { ...INDEX.sections, hero: { type: 'hero', settings: { heading: 'Welcome' }, disabled: true }, extra: { type: 'hero', settings: {} } };
    const result = summary(THEME, withIndex({ sections, order: ['faq', 'hero', 'extra'] }));
    expect(result.sections.hidden.map((s) => s.id)).toEqual(['hero']);
    expect(result.sections.shown.map((s) => s.id)).toEqual(['extra']);
    expect(result.sections.reordered.map((r) => [r.template, r.sections.map((s) => s.id)])).toEqual([['index', ['faq', 'hero', 'extra']]]);
  });

  it('does not call an added section a reorder', () => {
    const result = summary(THEME, withIndex({ sections: { ...INDEX.sections, fresh: { type: 'faq', settings: {} } }, order: ['fresh', 'hero', 'faq', 'extra'] }));
    expect(result.sections.reordered).toEqual([]);
  });

  it('counts each setting whose value differs and names it by its label, in a section, a block and the theme', () => {
    const sections = {
      ...INDEX.sections,
      hero: { type: 'hero', settings: { heading: 'Hello there' } },
      faq: { type: 'faq', settings: {}, blocks: { q1: { type: 'item', settings: { q: 'Two?' } } }, block_order: ['q1'] },
    };
    const settings = JSON.stringify({ current: { color_primary: '#abcdef', sections: { header: { settings: { tagline: 'Bye' } } } } });
    const result = summary(THEME, withIndex({ sections, order: INDEX.order }, { 'config/settings_data.json': settings }));
    expect(result.settings.count).toBe(4);
    const named = result.settings.names.map((n) => [n.scope, n.section?.en ?? '', n.label.en]);
    expect(named).toEqual(expect.arrayContaining([['theme', '', 'Primary'], ['section', 'Hero', 'Heading'], ['section', 'FAQ', 'Question'], ['section', 'Header', 'Tagline']]));
  });

  it('does not count the settings of a section that is itself added or removed', () => {
    const result = summary(THEME, withIndex({ sections: { hero: INDEX.sections['hero'] ?? {}, brand: { type: 'hero', settings: { heading: 'New' } } }, order: ['hero', 'brand'] }));
    expect(result.settings.count).toBe(0);
  });

  it('lists the pictures the draft has and the live version has not, and the ones whose bytes changed', () => {
    const result = summary(THEME, THEME, {
      before: { 'assets/a.png': bytes(1, 2), 'assets/b.png': bytes(3) },
      after: { 'assets/a.png': bytes(1, 9), 'assets/b.png': bytes(3), 'assets/c.png': bytes(4) },
    });
    expect(result.images).toEqual({ added: ['assets/c.png'], changed: ['assets/a.png'], removed: [] });
    expect(result.changed).toBe(true);
  });

  it('shows everything as new when the store has nothing live yet', () => {
    const result = summary(undefined, THEME);
    expect(result.sections.added.map((s) => s.id)).toEqual(expect.arrayContaining(['hero', 'faq', 'extra', 'main']));
    expect(result.settings.count).toBe(0);
  });

  it('caps the names it lists but never the count', () => {
    const many = Object.fromEntries(Array.from({ length: 45 }, (_, i) => [`s${String(i)}`, { type: 'hero', settings: { heading: `A${String(i)}` } }]));
    const before = withIndex({ sections: Object.fromEntries(Object.keys(many).map((id) => [id, { type: 'hero', settings: { heading: 'x' } }])), order: Object.keys(many) });
    const after = withIndex({ sections: many, order: Object.keys(many) });
    const result = summary(before, after);
    expect(result.settings.count).toBe(45);
    expect(result.settings.names.length).toBe(30);
  });
});
