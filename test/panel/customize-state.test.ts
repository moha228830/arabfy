// The customizer's working state (spec 13.4): what the merchant has changed since the version he opened, as
// pure moves on plain data. Reorder, hide, remove, add, blocks, values; and `toEdit`, which names only what
// changed, in the shape the server's edit takes.
import { describe, expect, it } from 'vitest';
import type { EditorState, SectionType } from '../../apps/panel/src/api/theme-editor-schemas.ts';
import { addBlock, addSection, initialState, isDirty, moveBlock, moveSection, removeBlock, removeSection, setDisabled, setValue, toEdit } from '../../apps/panel/src/lib/customize-state.ts';

const W = (text: string) => ({ ar: text, en: text });
const VIEW: EditorState['view'] = {
  pages: [
    { template: 'index', sections: [
      { id: 'hero', type: 'hero', name: W('Hero'), disabled: false, core: false, settings: { heading: 'Hi' }, blocks: [] },
      { id: 'faq', type: 'faq', name: W('FAQ'), disabled: false, core: false, settings: {}, blocks: [{ id: 'q1', type: 'item', settings: { q: 'A' } }, { id: 'q2', type: 'item', settings: { q: 'B' } }] },
      { id: 'about', type: 'about', name: W('About'), disabled: true, core: false, settings: {}, blocks: [] },
    ] },
    { template: 'product', sections: [{ id: 'main', type: 'main-product', name: W('Product'), disabled: false, core: true, settings: {}, blocks: [] }] },
  ],
  fixed: [{ id: 'header', type: 'header', name: W('Header'), disabled: false, core: false, settings: { tagline: 'x' }, blocks: [] }],
  sectionTypes: [],
  theme: { groups: [], values: { color_primary: '#111111' } },
};
const TYPE: SectionType = {
  type: 'hero', name: W('Hero'), addable: true, maxBlocks: 2,
  settings: [{ id: 'heading', type: 'text', label: W('Heading'), default: 'Welcome' }, { id: 'dark', type: 'checkbox', label: W('Dark') }],
  blocks: [{ type: 'item', name: W('Item'), settings: [{ id: 'q', type: 'text', label: W('Q'), default: 'new' }] }],
};

const section = (s: ReturnType<typeof initialState>): string[] | undefined => s.pages[0]?.sections[1]?.blocks.map((b) => b.id);
const ids = (state: ReturnType<typeof initialState>, template = 'index'): string[] => state.pages.find((p) => p.template === template)?.sections.map((s) => s.id) ?? [];

describe('moves', () => {
  const start = initialState(VIEW);

  it('moves a section up and down by one and stops at the ends', () => {
    expect(ids(moveSection(start, 'index', 'hero', 1))).toEqual(['faq', 'hero', 'about']);
    expect(ids(moveSection(start, 'index', 'about', -1))).toEqual(['hero', 'about', 'faq']);
    expect(ids(moveSection(start, 'index', 'hero', -1))).toEqual(['hero', 'faq', 'about']);
    expect(ids(moveSection(start, 'index', 'about', 1))).toEqual(['hero', 'faq', 'about']);
  });

  it('never changes the state it was given', () => {
    moveSection(start, 'index', 'hero', 1);
    removeSection(start, 'index', 'hero');
    expect(ids(start)).toEqual(['hero', 'faq', 'about']);
  });

  it('hides and shows a section, but never the main content', () => {
    expect(setDisabled(start, 'index', 'hero', true).pages[0]?.sections[0]?.disabled).toBe(true);
    expect(setDisabled(start, 'product', 'main', true).pages[1]?.sections[0]?.disabled).toBe(false);
  });

  it('removes a section, but never the main content', () => {
    expect(ids(removeSection(start, 'index', 'faq'))).toEqual(['hero', 'about']);
    expect(ids(removeSection(start, 'product', 'main'), 'product')).toEqual(['main']);
  });

  it('adds a section of a type with the schema defaults and an id no other section has', () => {
    const once = addSection(start, 'index', TYPE);
    const twice = addSection(once, 'index', TYPE);
    expect(ids(twice).slice(3)).toEqual(['hero-2', 'hero-3']);
    expect(twice.pages[0]?.sections[3]?.settings).toEqual({ heading: 'Welcome' });
  });

  it('adds, removes and moves blocks, and stops at the most the type holds', () => {
    const faqType: SectionType = { ...TYPE, type: 'faq' };
    expect(section(removeBlock(start, { kind: 'section', template: 'index', id: 'faq' }, 'q1'))).toEqual(['q2']);
    expect(section(moveBlock(start, { kind: 'section', template: 'index', id: 'faq' }, 'q2', -1))).toEqual(['q2', 'q1']);
    const full = addBlock(start, { kind: 'section', template: 'index', id: 'faq' }, faqType, 'item');
    expect(section(full)).toEqual(['q1', 'q2']);
    const room = addBlock(removeBlock(start, { kind: 'section', template: 'index', id: 'faq' }, 'q2'), { kind: 'section', template: 'index', id: 'faq' }, faqType, 'item');
    expect(section(room)).toEqual(['q1', 'item-1']);
    expect(room.pages[0]?.sections[1]?.blocks[1]?.settings).toEqual({ q: 'new' });
  });
});

describe('values', () => {
  const start = initialState(VIEW);

  it('sets a value on a section, a block, a layout section and the theme', () => {
    const a = setValue(start, { kind: 'section', template: 'index', id: 'hero' }, 'heading', 'Bye');
    expect(a.pages[0]?.sections[0]?.settings).toEqual({ heading: 'Bye' });
    const b = setValue(start, { kind: 'section', template: 'index', id: 'faq', blockId: 'q1' }, 'q', 'Z');
    expect(b.pages[0]?.sections[1]?.blocks[0]?.settings).toEqual({ q: 'Z' });
    expect(setValue(start, { kind: 'fixed', id: 'header' }, 'tagline', 'y').fixed[0]?.settings).toEqual({ tagline: 'y' });
    expect(setValue(start, { kind: 'theme' }, 'color_primary', '#222222').theme['color_primary']).toBe('#222222');
  });
});

describe('toEdit', () => {
  const start = initialState(VIEW);

  it('is nothing when nothing changed, and the state is clean', () => {
    expect(toEdit(start, initialState(VIEW))).toBeUndefined();
    expect(isDirty(start, initialState(VIEW))).toBe(false);
  });

  it('names only the page that changed, whole and in order, with hidden sections marked', () => {
    const edit = toEdit(initialState(VIEW), setDisabled(moveSection(start, 'index', 'hero', 1), 'index', 'faq', true));
    expect(edit?.pages?.map((p) => p.template)).toEqual(['index']);
    expect(edit?.pages?.[0]?.sections.map((s) => [s.id, s.disabled ?? false])).toEqual([['faq', true], ['hero', false], ['about', true]]);
    expect(edit?.fixed).toBeUndefined();
    expect(edit?.theme).toBeUndefined();
  });

  it('names only the theme values that changed, and the layout sections that changed', () => {
    const changed = setValue(setValue(start, { kind: 'theme' }, 'color_primary', '#222222'), { kind: 'fixed', id: 'header' }, 'tagline', 'y');
    const edit = toEdit(start, changed);
    expect(edit?.theme).toEqual({ color_primary: '#222222' });
    expect(edit?.fixed).toEqual([{ id: 'header', settings: { tagline: 'y' } }]);
    expect(edit?.pages).toBeUndefined();
  });

  it('carries blocks for every section of a changed page, in order', () => {
    const edit = toEdit(start, setValue(start, { kind: 'section', template: 'index', id: 'hero' }, 'heading', 'Bye'));
    expect(edit?.pages?.[0]?.sections[1]).toMatchObject({ id: 'faq', blocks: [{ id: 'q1' }, { id: 'q2' }] });
  });
});
