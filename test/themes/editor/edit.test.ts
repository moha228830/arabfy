// Turning the merchant's edit into theme files (spec 13.4): the edit is checked against the theme's own
// schemas, and applying it changes only `templates/*.json` and `config/settings_data.json` - never Liquid, never
// the schema file. A value that does not fit its setting, a section the theme does not have, or the loss of a
// page's main content is refused with the path that failed.
import { describe, expect, it } from 'vitest';
import { applyEdit, checkEdit, type ThemeEdit } from '../../../src/modules/themes/domain/editor/edit.ts';
import { THEME, rec } from './fixture.ts';

const CTX = { assets: new Set(['assets/hero-aaaaaaaa.png']) };
const VERSION = '11111111-1111-4111-8111-111111111111';

function problems(edit: ThemeEdit): string[] {
  return checkEdit(THEME, edit, CTX).map((p) => `${p.code}@${p.path}`);
}
const json = (files: Readonly<Record<string, string>>, path: string): Record<string, unknown> => rec(JSON.parse(files[path] ?? 'null'));
const sectionsOf = (files: Readonly<Record<string, string>>, path: string): Record<string, unknown> => rec(json(files, path)['sections']);
const bad = (settings: Record<string, unknown>): string[] => problems({ pages: [{ template: 'index', sections: [{ id: 'h', type: 'hero', settings }] }] });
const image = (value: unknown): string[] => problems({ pages: [{ template: 'index', sections: [{ id: 'h', type: 'hero', settings: { image: value } }] }] });

const INDEX: ThemeEdit = {
  pages: [{ template: 'index', sections: [
    { id: 'faq', type: 'faq', settings: { title: 'Questions' }, blocks: [{ id: 'q1', type: 'item', settings: { q: 'Changed?' } }] },
    { id: 'hero', type: 'hero', settings: { heading: 'Hi there' } },
  ] }],
};

describe('checkEdit', () => {
  it('accepts a reorder, a removal and edited values', () => {
    expect(problems(INDEX)).toEqual([]);
  });

  it('refuses an unknown page, section type, setting and block type, naming where', () => {
    expect(problems({ pages: [{ template: 'nope', sections: [] }] })).toContain('page_unknown@pages.nope');
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'a', type: 'ghost', settings: {} }] }] })).toContain('section_type_unknown@pages.index.a');
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'a', type: 'hero', settings: { nothing: 1 } }] }] })).toContain('setting_unknown@pages.index.a.nothing');
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'a', type: 'faq', settings: {}, blocks: [{ id: 'b', type: 'x', settings: {} }] }] }] })).toContain('block_type_unknown@pages.index.a.b');
  });

  it('refuses a section whose schema is missing, a duplicate id and an id that is not plain', () => {
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'a', type: 'plain', settings: {} }] }] })).toContain('section_type_unknown@pages.index.a');
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'a', type: 'hero', settings: {} }, { id: 'a', type: 'hero', settings: {} }] }] })).toContain('section_duplicate@pages.index.a');
    expect(problems({ pages: [{ template: 'index', sections: [{ id: '../x', type: 'hero', settings: {} }] }] })).toContain('section_id_invalid@pages.index.../x');
  });

  it('refuses the main content removed, hidden, or added to another page', () => {
    expect(problems({ pages: [{ template: 'product', sections: [] }] })).toContain('core_missing@pages.product.main');
    expect(problems({ pages: [{ template: 'product', sections: [{ id: 'main', type: 'main-product', settings: {}, disabled: true }] }] })).toContain('core_hidden@pages.product.main');
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'm', type: 'main-product', settings: {} }] }] })).toContain('section_type_unknown@pages.index.m');
  });

  it('refuses blocks beyond the most the section holds', () => {
    const many = ['a', 'b', 'c', 'd'].map((id) => ({ id, type: 'item', settings: {} }));
    expect(problems({ pages: [{ template: 'index', sections: [{ id: 'faq', type: 'faq', settings: {}, blocks: many }] }] })).toContain('blocks_too_many@pages.index.faq');
  });

  it('checks every value against the type of its setting', () => {
    expect(bad({ heading: 5 })).toContain('value_invalid@pages.index.h.heading');
    expect(bad({ heading: 'x'.repeat(5001) })).toContain('value_invalid@pages.index.h.heading');
    expect(bad({ dark: 'yes' })).toContain('value_invalid@pages.index.h.dark');
    expect(bad({ height: 55 })).toContain('value_invalid@pages.index.h.height');
    expect(bad({ height: 25 })).toEqual([]);
    expect(bad({ align: 'middle' })).toContain('value_invalid@pages.index.h.align');
    expect(bad({ tint: 'red' })).toContain('value_invalid@pages.index.h.tint');
    expect(bad({ tint: '#a1b2c3' })).toEqual([]);
    expect(bad({ link: 'javascript:alert(1)' })).toContain('value_invalid@pages.index.h.link');
    expect(bad({ link: '/pages/about' })).toEqual([]);
    expect(bad({ link: 'https://example.com/x' })).toEqual([]);
    expect(bad({ count: Number.NaN })).toContain('value_invalid@pages.index.h.count');
  });

  it('accepts an image only as empty, a path on the platform, or an upload that was staged', () => {
    expect(image('')).toEqual([]);
    expect(image({ src: `/assets/${VERSION}/a.png`, alt: 'x', width: 10, height: 10 })).toEqual([]);
    expect(image({ asset: 'assets/hero-aaaaaaaa.png', alt: '' })).toEqual([]);
    expect(image({ asset: 'assets/other-bbbbbbbb.png' })).toContain('asset_unknown@pages.index.h.image');
    expect(image({ src: 'https://evil.example/a.png' })).toContain('value_invalid@pages.index.h.image');
    expect(image({ src: '//evil.example/a.png' })).toContain('value_invalid@pages.index.h.image');
    expect(image('/assets/x.png')).toContain('value_invalid@pages.index.h.image');
  });

  it('checks the theme-wide settings and the layout sections the same way', () => {
    expect(problems({ theme: { color_primary: '#abcdef', font_ar: 'Tajawal' } })).toEqual([]);
    expect(problems({ theme: { font_ar: 'Comic Sans' } })).toContain('value_invalid@theme.font_ar');
    expect(problems({ theme: { nope: 1 } })).toContain('setting_unknown@theme.nope');
    expect(problems({ fixed: [{ id: 'header', settings: { tagline: 'New' } }] })).toEqual([]);
    expect(problems({ fixed: [{ id: 'footer', settings: {} }] })).toContain('fixed_unknown@fixed.footer');
  });

  it('refuses a result too large for a theme file', () => {
    const sections = Array.from({ length: 40 }, (_, i) => ({ id: `s${String(i)}`, type: 'hero', settings: { text: 'x'.repeat(5000), heading: 'y'.repeat(5000) } }));
    expect(problems({ pages: [{ template: 'index', sections }] })).toContain('file_too_large@templates/index.json');
  });
});

describe('applyEdit', () => {
  const applied = applyEdit(THEME, INDEX, { assetVersionId: VERSION });

  it('changes only the json files the edit touches, and not one Liquid file or the schema', () => {
    const changed = Object.keys(applied).filter((path) => applied[path] !== THEME[path]);
    expect(changed).toEqual(['templates/index.json']);
    expect(Object.keys(applied).toSorted()).toEqual(Object.keys(THEME).toSorted());
  });

  it('writes the order, drops what was removed and keeps what the edit did not mention', () => {
    const index = json(applied, 'templates/index.json');
    expect(index['order']).toEqual(['faq', 'hero']);
    const sections = sectionsOf(applied, 'templates/index.json');
    expect(Object.keys(sections)).toEqual(['faq', 'hero']);
    expect(rec(sections['hero'])['settings']).toEqual({ heading: 'Hi there' });
    expect(rec(sections['faq'])['block_order']).toEqual(['q1']);
  });

  it('hides with disabled: true and shows by dropping the key', () => {
    const hidden = applyEdit(THEME, { pages: [{ template: 'index', sections: [{ id: 'hero', type: 'hero', settings: {}, disabled: true }, { id: 'extra', type: 'hero', settings: {}, disabled: false }] }] }, { assetVersionId: VERSION });
    const sections = sectionsOf(hidden, 'templates/index.json');
    expect(rec(sections['hero'])['disabled']).toBe(true);
    expect(sections['extra']).not.toHaveProperty('disabled');
  });

  it('merges values into the stored ones, so a key the schema does not know survives', () => {
    const files = { ...THEME, 'templates/index.json': JSON.stringify({ sections: { h: { type: 'hero', settings: { old_key: 1, heading: 'a' } } }, order: ['h'], extra_top: true }) };
    const result = applyEdit(files, { pages: [{ template: 'index', sections: [{ id: 'h', type: 'hero', settings: { heading: 'b' } }] }] }, { assetVersionId: VERSION });
    const parsed = json(result, 'templates/index.json');
    expect(rec(sectionsOf(result, 'templates/index.json')['h'])['settings']).toEqual({ old_key: 1, heading: 'b' });
    expect(parsed['extra_top']).toBe(true);
  });

  it('turns an uploaded asset into a path on the new version, and writes theme and layout settings in settings_data', () => {
    const result = applyEdit(THEME, { theme: { logo: { asset: 'assets/hero-aaaaaaaa.png', alt: 'Logo', width: 10, height: 20 }, color_primary: '#abcdef' }, fixed: [{ id: 'header', settings: { tagline: 'Yo' } }] }, { assetVersionId: VERSION });
    const current = rec(json(result, 'config/settings_data.json')['current']);
    expect(current['logo']).toEqual({ src: `/assets/${VERSION}/hero-aaaaaaaa.png`, alt: 'Logo', width: 10, height: 20 });
    expect(current['color_primary']).toBe('#abcdef');
    expect(rec(rec(current['sections'])['header'])['settings']).toEqual({ tagline: 'Yo' });
    expect(Object.keys(result).filter((p) => result[p] !== THEME[p]).toSorted()).toEqual(['config/settings_data.json']);
  });

  it('moves the pictures a theme already used onto the new version when asked, so a copy never leans on its parent', () => {
    const OLD = '22222222-2222-4222-8222-222222222222';
    const files = { ...THEME, 'config/settings_data.json': JSON.stringify({ current: { logo: { src: `/assets/${OLD}/logo.png`, alt: '', width: 1, height: 1 } } }) };
    const result = applyEdit(files, { theme: {} }, { assetVersionId: VERSION, rebaseFrom: OLD });
    expect(result['config/settings_data.json']).toContain(`/assets/${VERSION}/logo.png`);
    expect(result['config/settings_data.json']).not.toContain(OLD);
  });
});

describe('EDT-15: a text setting may be written once per language', () => {
  it('accepts {ar, en} for text, long text and richtext, with either language missing', () => {
    expect(bad({ heading: { ar: 'مرحبا', en: 'Hello' } })).toEqual([]);
    expect(bad({ heading: { ar: 'مرحبا' } })).toEqual([]);
    expect(bad({ text: { en: 'Only English' } })).toEqual([]);
    expect(bad({ heading: { ar: '', en: '' } })).toEqual([]);
  });

  it('still accepts the plain string of the old form', () => {
    expect(bad({ heading: 'Same in both' })).toEqual([]);
  });

  it('refuses a language that is not ar or en, a value that is not text, and too long a value in either language', () => {
    expect(bad({ heading: { ar: 'a', fr: 'b' } })).toContain('value_invalid@pages.index.h.heading');
    expect(bad({ heading: { ar: 5 } })).toContain('value_invalid@pages.index.h.heading');
    expect(bad({ heading: { ar: 'x'.repeat(5001) } })).toContain('value_invalid@pages.index.h.heading');
    expect(bad({ heading: ['a'] })).toContain('value_invalid@pages.index.h.heading');
  });

  it('refuses the per-language form for a setting that is not words (a link, a colour)', () => {
    expect(bad({ link: { ar: '/a', en: '/b' } })).toContain('value_invalid@pages.index.h.link');
    expect(bad({ tint: { ar: '#ffffff' } })).toContain('value_invalid@pages.index.h.tint');
  });

  it('writes the object into the template as it was sent', () => {
    const edit: ThemeEdit = { pages: [{ template: 'index', sections: [{ id: 'hero', type: 'hero', settings: { heading: { ar: 'مرحبا', en: 'Hello' } } }] }] };
    expect(problems(edit)).toEqual([]);
    const files = applyEdit(THEME, edit, { assetVersionId: VERSION });
    const hero = rec(sectionsOf(files, 'templates/index.json')['hero']);
    expect(rec(hero['settings'])['heading']).toEqual({ ar: 'مرحبا', en: 'Hello' });
  });
});
