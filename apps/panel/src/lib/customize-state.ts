// The customizer's working state (spec 13.4): the pages, sections, blocks and values the merchant is
// changing, as plain data and pure moves (each returns a new state and leaves the old one alone, so "undo
// my changes" is only keeping the first). `toEdit` says what differs from the version he opened, in the
// shape the server's edit takes. The main content of a page can move but never be hidden or removed: the
// server refuses it too, this keeps the screen from offering it.
import type { Block, EditorState, Section, SectionType, Values } from '../api/theme-editor-schemas.ts';

export interface EditState {
  readonly pages: readonly { readonly template: string; readonly sections: readonly Section[] }[];
  readonly fixed: readonly Section[];
  readonly theme: Values;
}

/** Where a value lives: a section of a page (or one of its blocks), a layout section, or the theme itself. */
export type Scope =
  | { readonly kind: 'section'; readonly template: string; readonly id: string; readonly blockId?: string }
  | { readonly kind: 'fixed'; readonly id: string; readonly blockId?: string }
  | { readonly kind: 'theme' };

export interface SectionEdit {
  readonly id: string;
  readonly type: string;
  readonly disabled?: boolean;
  readonly settings: Values;
  readonly blocks?: readonly { readonly id: string; readonly type: string; readonly settings: Values }[];
}

export interface ThemeEdit {
  readonly pages?: readonly { readonly template: string; readonly sections: readonly SectionEdit[] }[];
  readonly fixed?: readonly { readonly id: string; readonly settings: Values; readonly blocks?: SectionEdit['blocks'] }[];
  readonly theme?: Values;
}

export function initialState(view: EditorState['view']): EditState {
  return structuredClone({ pages: view.pages, fixed: view.fixed, theme: view.theme.values });
}

function onPage(state: EditState, template: string, change: (sections: readonly Section[]) => readonly Section[]): EditState {
  return { ...state, pages: state.pages.map((page) => (page.template === template ? { ...page, sections: change(page.sections) } : page)) };
}

function onSection(state: EditState, template: string, id: string, change: (section: Section) => Section): EditState {
  return onPage(state, template, (sections) => sections.map((section) => (section.id === id ? change(section) : section)));
}

function shifted<T>(items: readonly T[], from: number, delta: number): T[] {
  const to = from + delta;
  if (from < 0 || to < 0 || to >= items.length) return [...items];
  const next = [...items];
  const [moved] = next.splice(from, 1);
  if (moved !== undefined) next.splice(to, 0, moved);
  return next;
}

export function moveSection(state: EditState, template: string, id: string, delta: number): EditState {
  return onPage(state, template, (sections) => shifted(sections, sections.findIndex((s) => s.id === id), delta));
}

export function setDisabled(state: EditState, template: string, id: string, disabled: boolean): EditState {
  return onSection(state, template, id, (section) => (section.core ? section : { ...section, disabled }));
}

export function removeSection(state: EditState, template: string, id: string): EditState {
  return onPage(state, template, (sections) => sections.filter((section) => section.id !== id || section.core));
}

function freeId(taken: ReadonlySet<string>, base: string, first: number, bare: boolean): string {
  const stem = base.slice(0, 34);
  if (bare && !taken.has(stem)) return stem;
  for (let n = first; ; n += 1) {
    const candidate = `${stem}-${String(n)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

function defaultsOf(settings: SectionType['settings']): Values {
  return Object.fromEntries(settings.flatMap((setting) => (setting.default === undefined ? [] : [[setting.id, setting.default] as const])));
}

export function addSection(state: EditState, template: string, type: SectionType): EditState {
  return onPage(state, template, (sections) => {
    const id = freeId(new Set(sections.map((s) => s.id)), type.type, 2, true);
    return [...sections, { id, type: type.type, name: type.name, disabled: false, core: false, settings: defaultsOf(type.settings), blocks: [] }];
  });
}

function changeContainer(state: EditState, scope: Exclude<Scope, { kind: 'theme' }>, change: (section: Section) => Section): EditState {
  if (scope.kind === 'section') return onSection(state, scope.template, scope.id, change);
  return { ...state, fixed: state.fixed.map((section) => (section.id === scope.id ? change(section) : section)) };
}

export function addBlock(state: EditState, scope: Exclude<Scope, { kind: 'theme' }>, type: SectionType, blockType: string): EditState {
  const schema = type.blocks.find((b) => b.type === blockType);
  if (schema === undefined) return state;
  return changeContainer(state, scope, (section) => {
    if (type.maxBlocks !== undefined && section.blocks.length >= type.maxBlocks) return section;
    const id = freeId(new Set(section.blocks.map((b) => b.id)), blockType, 1, false);
    return { ...section, blocks: [...section.blocks, { id, type: blockType, settings: defaultsOf(schema.settings) }] };
  });
}

export function removeBlock(state: EditState, scope: Exclude<Scope, { kind: 'theme' }>, blockId: string): EditState {
  return changeContainer(state, scope, (section) => ({ ...section, blocks: section.blocks.filter((b) => b.id !== blockId) }));
}

export function moveBlock(state: EditState, scope: Exclude<Scope, { kind: 'theme' }>, blockId: string, delta: number): EditState {
  return changeContainer(state, scope, (section) => ({ ...section, blocks: shifted(section.blocks, section.blocks.findIndex((b) => b.id === blockId), delta) }));
}

export function setValue(state: EditState, scope: Scope, key: string, value: unknown): EditState {
  if (scope.kind === 'theme') return { ...state, theme: { ...state.theme, [key]: value } };
  return changeContainer(state, scope, (section) => {
    if (scope.blockId === undefined) return { ...section, settings: { ...section.settings, [key]: value } };
    return { ...section, blocks: section.blocks.map((block): Block => (block.id === scope.blockId ? { ...block, settings: { ...block.settings, [key]: value } } : block)) };
  });
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function isDirty(baseline: EditState, current: EditState): boolean {
  return !same(baseline, current);
}

function sectionEdit(section: Section, before: Section | undefined): SectionEdit {
  const hasBlocks = section.blocks.length > 0 || (before?.blocks.length ?? 0) > 0;
  return {
    id: section.id,
    type: section.type,
    ...(section.disabled ? { disabled: true } : {}),
    settings: section.settings,
    ...(hasBlocks ? { blocks: section.blocks.map(({ id, type, settings }) => ({ id, type, settings })) } : {}),
  };
}

/** What differs from the baseline, or undefined when nothing does. */
export function toEdit(baseline: EditState, current: EditState): ThemeEdit | undefined {
  const pages = current.pages.flatMap((page) => {
    const before = baseline.pages.find((p) => p.template === page.template);
    if (before !== undefined && same(before, page)) return [];
    return [{ template: page.template, sections: page.sections.map((section) => sectionEdit(section, before?.sections.find((s) => s.id === section.id))) }];
  });
  const fixed = current.fixed.flatMap((section) => {
    const before = baseline.fixed.find((s) => s.id === section.id);
    if (before !== undefined && same(before.settings, section.settings) && same(before.blocks, section.blocks)) return [];
    const { blocks } = sectionEdit(section, before);
    return [{ id: section.id, settings: section.settings, ...(blocks === undefined ? {} : { blocks }) }];
  });
  const theme = Object.fromEntries(Object.entries(current.theme).filter(([key, value]) => !same(baseline.theme[key], value)));
  if (pages.length === 0 && fixed.length === 0 && Object.keys(theme).length === 0) return undefined;
  return { ...(pages.length > 0 ? { pages } : {}), ...(fixed.length > 0 ? { fixed } : {}), ...(Object.keys(theme).length > 0 ? { theme } : {}) };
}
