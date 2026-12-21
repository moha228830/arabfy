// What the editor shows of a theme version (spec 13.4), made from its text files alone: the pages (the JSON
// templates) with their sections in order and their values, the sections that stand in the layout (header and
// footer, whose values live in `config/settings_data.json`), the section types a page may add, and the theme-wide
// settings. It reads leniently: a file that is missing or broken shows less, it never throws.
import type { ThemeSource } from '../render-types.ts';
import { parseSectionSchema, parseSettingsSchema, type BlockSchema, type EditorSetting, type SectionSchemaView, type SettingGroup, type Words } from './schema.ts';

export interface EditorBlockView {
  readonly id: string;
  readonly type: string;
  readonly settings: Readonly<Record<string, unknown>>;
}

export interface EditorSectionView {
  readonly id: string;
  readonly type: string;
  readonly name: Words;
  readonly disabled: boolean;
  /** The main content of a page (`main-*`): it can move, but not be removed or hidden. */
  readonly core: boolean;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly blocks: readonly EditorBlockView[];
}

export interface SectionTypeView {
  readonly type: string;
  readonly name: Words;
  readonly settings: readonly EditorSetting[];
  readonly blocks: readonly BlockSchema[];
  readonly maxBlocks?: number;
  readonly addable: boolean;
}

export interface EditorView {
  readonly pages: readonly { readonly template: string; readonly sections: readonly EditorSectionView[] }[];
  readonly fixed: readonly EditorSectionView[];
  readonly sectionTypes: readonly SectionTypeView[];
  readonly theme: { readonly groups: readonly SettingGroup[]; readonly values: Readonly<Record<string, unknown>> };
}

export const CORE_PREFIX = 'main-';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseJson(text: string | undefined): unknown {
  if (text === undefined) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** `sections/hero.liquid` -> `hero` and its schema, for every section file that has a schema. */
export function sectionSchemas(files: ThemeSource): ReadonlyMap<string, SectionSchemaView> {
  const found = new Map<string, SectionSchemaView>();
  for (const [path, text] of Object.entries(files)) {
    const match = /^sections\/([^/]+)\.liquid$/u.exec(path);
    const schema = match?.[1] === undefined ? undefined : parseSectionSchema(text);
    if (match?.[1] !== undefined && schema !== undefined) found.set(match[1], schema);
  }
  return found;
}

function blocksOf(instance: Record<string, unknown>): readonly EditorBlockView[] {
  const blocks = isRecord(instance['blocks']) ? instance['blocks'] : {};
  const order = Array.isArray(instance['block_order']) ? instance['block_order'].filter((id): id is string => typeof id === 'string') : Object.keys(blocks);
  return order.flatMap((id): EditorBlockView[] => {
    const block = Object.hasOwn(blocks, id) ? blocks[id] : undefined;
    return isRecord(block) && typeof block['type'] === 'string' ? [{ id, type: block['type'], settings: isRecord(block['settings']) ? block['settings'] : {} }] : [];
  });
}

function sectionOf(id: string, type: string, instance: Record<string, unknown>, schemas: ReadonlyMap<string, SectionSchemaView>): EditorSectionView {
  return {
    id,
    type,
    name: schemas.get(type)?.name ?? { ar: type, en: type },
    disabled: instance['disabled'] === true,
    core: type.startsWith(CORE_PREFIX),
    settings: isRecord(instance['settings']) ? instance['settings'] : {},
    blocks: blocksOf(instance),
  };
}

function pageOf(template: string, text: string, schemas: ReadonlyMap<string, SectionSchemaView>): EditorView['pages'][number] | undefined {
  const json = parseJson(text);
  if (!isRecord(json) || !isRecord(json['sections'])) return undefined;
  const instances = json['sections'];
  const order = Array.isArray(json['order']) ? json['order'].filter((id): id is string => typeof id === 'string') : Object.keys(instances);
  const sections = order.flatMap((id): EditorSectionView[] => {
    const instance = Object.hasOwn(instances, id) ? instances[id] : undefined;
    return isRecord(instance) && typeof instance['type'] === 'string' ? [sectionOf(id, instance['type'], instance, schemas)] : [];
  });
  return { template, sections };
}

/** The stored `current` object of `config/settings_data.json`. */
export function currentOf(files: ThemeSource): Record<string, unknown> {
  const data = parseJson(files['config/settings_data.json']);
  return isRecord(data) && isRecord(data['current']) ? data['current'] : {};
}

export function buildEditorView(files: ThemeSource): EditorView {
  const schemas = sectionSchemas(files);
  const pages = Object.entries(files)
    .toSorted(([a], [b]) => a.localeCompare(b))
    .flatMap(([path, text]) => {
      const match = /^templates\/([^/]+)\.json$/u.exec(path);
      const page = match?.[1] === undefined ? undefined : pageOf(match[1], text, schemas);
      return page === undefined ? [] : [page];
    });

  const current = currentOf(files);
  const statics = isRecord(current['sections']) ? current['sections'] : {};
  const fixed = Object.entries(statics).flatMap(([id, instance]): EditorSectionView[] =>
    isRecord(instance) && schemas.has(id) ? [sectionOf(id, id, instance, schemas)] : [],
  );
  const fixedTypes = new Set(fixed.map((section) => section.type));

  const sectionTypes = [...schemas].map(([type, schema]): SectionTypeView => ({
    type,
    name: schema.name.en === '' ? { ar: type, en: type } : schema.name,
    settings: schema.settings,
    blocks: schema.blocks,
    ...(schema.maxBlocks === undefined ? {} : { maxBlocks: schema.maxBlocks }),
    addable: !type.startsWith(CORE_PREFIX) && !fixedTypes.has(type),
  }));

  const groups = parseSettingsSchema(files['config/settings_schema.json'] ?? '');
  const { sections: _sections, ...stored } = current;
  const values: Record<string, unknown> = {};
  for (const setting of groups.flatMap((group) => group.settings)) {
    const value = Object.hasOwn(stored, setting.id) ? stored[setting.id] : setting.default;
    if (value !== undefined) values[setting.id] = value;
  }
  return { pages, fixed, sectionTypes, theme: { groups, values } };
}
