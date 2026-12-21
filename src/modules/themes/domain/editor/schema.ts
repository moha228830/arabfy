// What the theme editor reads from a theme (spec 13.4): a section's `{% schema %}` and the theme-wide
// `config/settings_schema.json`. Both are only read to draw a form; nothing here runs Liquid. A schema that
// is missing or broken offers nothing: the gate is the one that refuses a broken theme, not the editor.
import { SETTING_TYPES } from '../contract.ts';

export type SettingType = (typeof SETTING_TYPES)[number];

/** A merchant-facing word in both languages; a theme that wrote one string meant it for both. */
export interface Words {
  readonly ar: string;
  readonly en: string;
}

export interface EditorOption {
  readonly value: string;
  readonly label: Words;
}

export interface EditorSetting {
  readonly id: string;
  readonly type: SettingType;
  readonly label: Words;
  readonly info?: Words;
  readonly default?: unknown;
  readonly options?: readonly EditorOption[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly unit?: string;
}

export interface BlockSchema {
  readonly type: string;
  readonly name: Words;
  readonly settings: readonly EditorSetting[];
}

export interface SectionSchemaView {
  readonly name: Words;
  readonly settings: readonly EditorSetting[];
  readonly blocks: readonly BlockSchema[];
  readonly maxBlocks?: number;
}

export interface SettingGroup {
  readonly name: Words;
  readonly settings: readonly EditorSetting[];
}

const SCHEMA = /\{%-?\s*schema\s*-?%\}([\s\S]*?)\{%-?\s*endschema\s*-?%\}/u;
const WORDS_MAX = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function words(value: unknown, fallback: string): Words {
  if (typeof value === 'string' && value !== '') return { ar: value.slice(0, WORDS_MAX), en: value.slice(0, WORDS_MAX) };
  if (isRecord(value)) {
    const ar = typeof value['ar'] === 'string' ? value['ar'] : '';
    const en = typeof value['en'] === 'string' ? value['en'] : '';
    if (ar !== '' || en !== '') return { ar: (ar || en).slice(0, WORDS_MAX), en: (en || ar).slice(0, WORDS_MAX) };
  }
  return { ar: fallback, en: fallback };
}

function isSettingType(type: unknown): type is SettingType {
  return typeof type === 'string' && (SETTING_TYPES as readonly string[]).includes(type);
}

function number(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function optionsOf(value: unknown): readonly EditorOption[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const options: EditorOption[] = [];
  for (const item of value) {
    if (isRecord(item) && typeof item['value'] === 'string') options.push({ value: item['value'], label: words(item['label'], item['value']) });
  }
  return options;
}

function settingOf(raw: unknown): EditorSetting | undefined {
  if (!isRecord(raw) || !isSettingType(raw['type']) || typeof raw['id'] !== 'string' || raw['id'] === '') return undefined;
  const id = raw['id'];
  const options = optionsOf(raw['options']);
  const [min, max, step] = [number(raw['min']), number(raw['max']), number(raw['step'])];
  return {
    id,
    type: raw['type'],
    label: words(raw['label'], id),
    ...(raw['info'] === undefined ? {} : { info: words(raw['info'], '') }),
    ...(raw['default'] === undefined ? {} : { default: raw['default'] }),
    ...(options === undefined ? {} : { options }),
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
    ...(step === undefined ? {} : { step }),
    ...(typeof raw['unit'] === 'string' ? { unit: raw['unit'].slice(0, 12) } : {}),
  };
}

function settingsOf(raw: unknown): readonly EditorSetting[] {
  return Array.isArray(raw) ? raw.flatMap((item) => settingOf(item) ?? []) : [];
}

/** The schema of a section file, or undefined when it has none, or it is not JSON, or it is not an object. */
export function parseSectionSchema(liquid: string): SectionSchemaView | undefined {
  const match = SCHEMA.exec(liquid);
  if (match === null) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(match[1] ?? '');
  } catch {
    return undefined;
  }
  if (!isRecord(raw)) return undefined;
  const blocks = Array.isArray(raw['blocks'])
    ? raw['blocks'].flatMap((block): BlockSchema[] =>
        isRecord(block) && typeof block['type'] === 'string' && !block['type'].startsWith('@')
          ? [{ type: block['type'], name: words(block['name'], block['type']), settings: settingsOf(block['settings']) }]
          : [],
      )
    : [];
  const maxBlocks = number(raw['max_blocks']);
  return { name: words(raw['name'], ''), settings: settingsOf(raw['settings']), blocks, ...(maxBlocks === undefined ? {} : { maxBlocks }) };
}

/** The groups of `config/settings_schema.json`; empty when the file is not a list of groups. */
export function parseSettingsSchema(json: string): readonly SettingGroup[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((group): SettingGroup[] => (isRecord(group) ? [{ name: words(group['name'], ''), settings: settingsOf(group['settings']) }] : []));
}
