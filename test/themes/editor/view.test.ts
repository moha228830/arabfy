// The editor's read side: what a version's files say, as the screen needs them (spec 13.4): the pages
// and their sections in order with their values, the sections that stand in the layout, the section types a
// page may add, and the theme-wide settings with their values.
import { describe, expect, it } from 'vitest';
import { buildEditorView } from '../../../src/modules/themes/domain/editor/view.ts';
import { THEME } from './fixture.ts';

const view = buildEditorView(THEME);

describe('buildEditorView', () => {
  it('lists the pages that have a template, each with its sections in the order of the file', () => {
    expect(view.pages.map((p) => p.template).toSorted()).toEqual(['404', 'index', 'product']);
    const index = view.pages.find((p) => p.template === 'index');
    expect(index?.sections.map((s) => s.id)).toEqual(['hero', 'faq', 'extra']);
  });

  it('gives each section its name, values, blocks in block order, and whether it is hidden', () => {
    const sections = view.pages.find((p) => p.template === 'index')?.sections ?? [];
    expect(sections[0]).toMatchObject({ type: 'hero', name: { en: 'Hero' }, disabled: false, settings: { heading: 'Welcome' }, blocks: [] });
    expect(sections[1]?.blocks).toEqual([{ id: 'q1', type: 'item', settings: { q: 'One?' } }]);
    expect(sections[2]?.disabled).toBe(true);
  });

  it('marks the main content of a page as core: it can move but never be removed or hidden', () => {
    expect(view.pages.find((p) => p.template === 'product')?.sections[0]?.core).toBe(true);
    expect(view.pages.find((p) => p.template === 'index')?.sections[0]?.core).toBe(false);
  });

  it('offers to add only sections that have a schema and are not the main content nor a fixed section', () => {
    expect(view.sectionTypes.filter((t) => t.addable).map((t) => t.type).toSorted()).toEqual(['faq', 'hero']);
    expect(view.sectionTypes.find((t) => t.type === 'faq')).toMatchObject({ maxBlocks: 3, blocks: [{ type: 'item' }] });
  });

  it('reads the sections of the layout from the settings data, with their values', () => {
    expect(view.fixed).toHaveLength(1);
    expect(view.fixed[0]).toMatchObject({ id: 'header', type: 'header', settings: { tagline: 'Hi' } });
  });

  it('reads the theme-wide settings with the stored value, or the schema default', () => {
    expect(view.theme.groups.map((g) => g.name.en)).toEqual(['Colors', 'Logo', 'Fonts']);
    expect(view.theme.values['color_primary']).toBe('#111111');
    expect(view.theme.values['font_ar']).toBe('system');
  });

  it('never fails on a theme with missing or broken files: it shows what it can', () => {
    const broken = buildEditorView({ 'templates/index.json': 'not json', 'config/settings_data.json': '[]' });
    expect(broken.pages).toEqual([]);
    expect(broken.theme.groups).toEqual([]);
  });
});
