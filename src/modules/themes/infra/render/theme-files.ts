// Reading the theme's JSON files (spec §11.1, docs/spec/theme-liquid.md): the
// template files, section schemas, theme settings and locale files. A file that
// does not parse is a render failure that names the file.
import { z } from 'zod';
import type { Locale } from '../../domain/contract.ts';
import { isLocalizedType, textFor } from '../../domain/localized-text.ts';
import { ownAssetOf } from '../../domain/own-asset.ts';
import { schemaWords } from '../../domain/schema-words.ts';
import { liquidAbort } from './errors.ts';

export type Obj = Record<string, unknown>;

const settingDef = z.looseObject({ type: z.string(), id: z.string().optional(), default: z.unknown().optional() });
export type SettingDef = z.infer<typeof settingDef>;

export const sectionSchema = z.looseObject({
  name: schemaWords.optional(),
  settings: z.array(settingDef).default([]),
  blocks: z.array(z.looseObject({ type: z.string(), settings: z.array(settingDef).default([]) })).default([]),
});
export type SectionSchema = z.infer<typeof sectionSchema>;

// `disabled` is the merchant's «hide» in the theme editor (spec 11.4.1): the engine draws nothing for it.
const blockInstance = z.looseObject({ type: z.string(), settings: z.record(z.string(), z.unknown()).default({}), disabled: z.boolean().optional() });
export const sectionInstance = z.looseObject({
  type: z.string(),
  settings: z.record(z.string(), z.unknown()).default({}),
  blocks: z.record(z.string(), blockInstance).default({}),
  block_order: z.array(z.string()).optional(),
  disabled: z.boolean().optional(),
});
export type SectionInstance = z.infer<typeof sectionInstance>;

export const templateJson = z.looseObject({
  sections: z.record(z.string(), sectionInstance).default({}),
  order: z.array(z.string()).default([]),
});
export type TemplateJson = z.infer<typeof templateJson>;

const settingsData = z.looseObject({ current: z.record(z.string(), z.unknown()).default({}) });
const schemaGroups = z.array(z.looseObject({ settings: z.array(settingDef).default([]) }));
const staticSection = z.looseObject({
  settings: z.record(z.string(), z.unknown()).default({}),
  blocks: z.record(z.string(), blockInstance).default({}),
  block_order: z.array(z.string()).optional(),
});

/** Parse JSON text with a zod schema; any problem names the file. */
export function readJson<T>(text: string, schema: z.ZodType<T>, file: string): T {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw liquidAbort(`${file}: invalid JSON (${error instanceof Error ? error.message : 'parse error'})`, file);
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) throw liquidAbort(`${file}: ${parsed.error.issues[0]?.message ?? 'invalid shape'}`, file);
  return parsed.data;
}

/** An image the platform serves: a path on this site, never another host (docs/spec/theme-liquid.md). */
function imageValue(value: unknown, id: string, file: string, themeVersionId: string): Obj | undefined {
  if (value === '' || value === null || value === undefined) return undefined;
  const parsed = z.object({ src: z.string(), alt: z.string().default(''), width: z.number().default(0), height: z.number().default(0) }).safeParse(value);
  if (!parsed.success || !parsed.data.src.startsWith('/') || parsed.data.src.startsWith('//') || parsed.data.src.includes('\\')) {
    throw liquidAbort(`${file}: image_picker "${id}" must be an object with a src path on this site`, file);
  }
  // The theme's own picture, named without a version, is this version's file (docs/spec/theme-liquid.md).
  const own = ownAssetOf(parsed.data.src);
  return own === undefined ? { ...parsed.data } : { ...parsed.data, src: `/assets/${encodeURIComponent(themeVersionId)}/${encodeURIComponent(own)}` };
}

function settingValue(def: SettingDef, value: unknown, file: string, locale: Locale, themeVersionId: string): unknown {
  const id = def.id ?? '';
  const raw = value === undefined ? def.default : value;
  switch (def.type) {
    case 'image_picker':
      return imageValue(raw, id, file, themeVersionId);
    case 'checkbox':
      return raw === true || raw === 'true';
    case 'number':
    case 'range': {
      if (typeof raw === 'number') return raw;
      return typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw)) ? Number(raw) : undefined;
    }
    default:
      // Words a visitor reads may be written per language (spec 11.4.1); the page takes its own, blank when none.
      return isLocalizedType(def.type) ? textFor(raw, locale) : raw;
  }
}

/** Setting values with schema defaults and types applied, for the page's language; unknown keys pass through. */
export function resolveSettings(defs: readonly SettingDef[], values: Readonly<Obj>, file: string, locale: Locale, themeVersionId: string): Obj {
  const out: Obj = { ...values };
  for (const def of defs) {
    if (def.id === undefined) continue;
    out[def.id] = settingValue(def, values[def.id], file, locale, themeVersionId);
  }
  return out;
}

/** `config/settings_data.json` under `current`, with `settings_schema.json` defaults. */
export function themeSettings(dataText: string | undefined, schemaText: string | undefined, locale: Locale, themeVersionId: string): { settings: Obj; statics: Obj } {
  const current = dataText === undefined ? {} : readJson(dataText, settingsData, 'config/settings_data.json').current;
  const groups = schemaText === undefined ? [] : readJson(schemaText, schemaGroups, 'config/settings_schema.json');
  const { sections, ...values } = current;
  const defs = groups.flatMap((group) => group.settings);
  return { settings: resolveSettings(defs, values, 'config/settings_data.json', locale, themeVersionId), statics: z.record(z.string(), z.unknown()).catch({}).parse(sections) };
}

/** `current.sections.<name>`: a static section's own settings and blocks. */
export function staticSectionInstance(statics: Obj, name: string): SectionInstance {
  const raw = Object.hasOwn(statics, name) ? statics[name] : undefined;
  const parsed = staticSection.safeParse(raw ?? {});
  const data = parsed.success ? parsed.data : { settings: {}, blocks: {}, block_order: undefined };
  return { type: name, settings: data.settings, blocks: data.blocks, ...(data.block_order === undefined ? {} : { block_order: data.block_order }) };
}
