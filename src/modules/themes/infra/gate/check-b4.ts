// b4, schemas (spec §11.5): the {% schema %} of every section is valid JSON of
// the right shape, setting types are the contract's, ids are unique, and every
// setting a template reads (`section.settings.x`, `block.settings.x`,
// `settings.x`) or a template file sets is defined.
import { schemaWords } from '../../domain/schema-words.ts';
import { APP_BLOCK_TYPE, SETTING_TYPES } from '../../domain/contract.ts';
import { ownAssetOf } from '../../domain/own-asset.ts';
import { z } from 'zod';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { GateTheme } from '../../application/gate/types.ts';
import { variablesUsed } from './gate-liquid.ts';
import { problem } from './problem.ts';
import { jsonOf, modelOf, type LiquidFile, type ThemeModel } from './theme-model.ts';

export { SETTING_TYPES };

const settingDef = z.looseObject({
  type: z.string(),
  id: z.string().min(1),
  options: z.array(z.unknown()).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
});
type SettingDef = z.infer<typeof settingDef>;

const sectionSchema = z.looseObject({
  name: schemaWords,
  settings: z.array(settingDef).default([]),
  blocks: z.array(z.looseObject({ type: z.string().min(1), settings: z.array(settingDef).default([]) })).default([]),
});
type SectionSchema = z.infer<typeof sectionSchema>;

const themeGroups = z.array(z.looseObject({ settings: z.array(settingDef).default([]) }));

const readableSection = z.looseObject({
  type: z.string().optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
  blocks: z.record(z.string(), z.looseObject({ type: z.string(), settings: z.record(z.string(), z.unknown()).default({}) })).default({}),
});
type ReadableSection = z.infer<typeof readableSection>;
const templateFile = z.looseObject({ sections: z.record(z.string(), readableSection).default({}) });
const settingsData = z.looseObject({ current: z.looseObject({ sections: z.record(z.string(), readableSection).default({}) }).default({ sections: {} }) });

/** What a section's schema says, per section file; undefined when it has none or cannot be read. */
function schemaOf(file: LiquidFile, out: GateProblem[]): SectionSchema | undefined {
  const schemas = file.scan.schemas;
  if (schemas.length === 0) {
    out.push(problem('b4.schema_missing', file.path, 'a section needs a {% schema %} with its name and settings.', 'القسم يحتاج {% schema %} فيه اسمه وإعداداته.'));
    return undefined;
  }
  if (schemas.length > 1) {
    out.push(problem('b4.schema_invalid', file.path, 'a section has one {% schema %}, not several.', 'للقسم {% schema %} واحد لا أكثر.', schemas[1]?.line));
    return undefined;
  }
  const first = schemas[0];
  let raw: unknown;
  try {
    raw = JSON.parse(first?.text ?? '');
  } catch (error) {
    const why = error instanceof Error ? error.message : 'invalid JSON';
    out.push(problem('b4.schema_invalid', file.path, `the {% schema %} is not valid JSON: ${why}`, `محتوى {% schema %} ليس JSON صالحًا: ${why}`, first?.line));
    return undefined;
  }
  const parsed = sectionSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue === undefined ? '' : ` (${issue.path.join('.') || 'root'}: ${issue.message})`;
    out.push(problem('b4.schema_invalid', file.path, `the {% schema %} has the wrong shape${where}.`, `شكل {% schema %} غير صحيح${where}.`, first?.line));
    return undefined;
  }
  return parsed.data;
}

function checkDefs(file: string, owner: string, defs: readonly SettingDef[], out: GateProblem[]): void {
  const seen = new Set<string>();
  for (const def of defs) {
    if (seen.has(def.id)) {
      out.push(problem('b4.setting_duplicate', file, `${owner}: the setting id "${def.id}" is used twice.`, `${owner}: المعرّف "${def.id}" مكرر.`));
    }
    seen.add(def.id);
    if (!(SETTING_TYPES as readonly string[]).includes(def.type)) {
      out.push(problem('b4.setting_type_unknown', file, `${owner}: the setting "${def.id}" has the type "${def.type}", which is not a theme setting type (${SETTING_TYPES.join(', ')}).`, `${owner}: الإعداد "${def.id}" نوعه "${def.type}" وليس من أنواع الإعدادات (${SETTING_TYPES.join('، ')}).`));
    }
    if (def.type === 'select' && (def.options === undefined || def.options.length === 0)) {
      out.push(problem('b4.setting_invalid', file, `${owner}: the select setting "${def.id}" needs a non-empty options list.`, `${owner}: الإعداد "${def.id}" من نوع select ويحتاج قائمة options غير فارغة.`));
    }
    if (def.type === 'range' && (def.min === undefined || def.max === undefined)) {
      out.push(problem('b4.setting_invalid', file, `${owner}: the range setting "${def.id}" needs min and max.`, `${owner}: الإعداد "${def.id}" من نوع range ويحتاج min و max.`));
    }
  }
}

/** A name that begins with `@` is the engine's (spec 15.1): only `@app`, and it brings no settings, because the app brings them. */
function reservedBlock(file: string, block: SectionSchema['blocks'][number], out: GateProblem[]): void {
  if (!block.type.startsWith('@')) return;
  if (block.type !== APP_BLOCK_TYPE) {
    out.push(problem('b4.block_type_reserved', file, `the block type "${block.type}" begins with @, which is kept for the engine; the only one it knows is "${APP_BLOCK_TYPE}".`, `نوع الكتلة "${block.type}" يبدأ بـ @ وهو محجوز للمحرّك، والمعروف منه "${APP_BLOCK_TYPE}" فقط.`));
  } else if (block.settings.length > 0) {
    out.push(problem('b4.block_type_reserved', file, `the block type "${APP_BLOCK_TYPE}" is filled by an app and takes no settings from the theme.`, `نوع الكتلة "${APP_BLOCK_TYPE}" يملؤه تطبيق، ولا يأخذ إعدادات من الثيم.`));
  }
}

function themeSettingIds(model: ThemeModel, out: GateProblem[]): ReadonlySet<string> | undefined {
  const path = 'config/settings_schema.json';
  const raw = jsonOf(model, path);
  if (raw === undefined) return undefined;
  const parsed = themeGroups.safeParse(raw);
  if (!parsed.success) {
    out.push(problem('b4.schema_invalid', path, 'the theme settings schema must be a list of groups, each with a settings list of {type, id}.', 'مخطط إعدادات الثيم يجب أن يكون قائمة مجموعات، في كل منها قائمة settings من {type, id}.'));
    return undefined;
  }
  const defs = parsed.data.flatMap((group) => group.settings);
  checkDefs(path, 'theme settings', defs, out);
  return new Set(defs.map((d) => d.id));
}

/**
 * An image setting that names the theme's own picture (`/assets/hero.jpg`) names a file the theme has. Said here, where
 * check_theme reads it, and not left to the browser check, which can only say that some address did not load.
 */
function missingPictures(model: ThemeModel, path: string, owner: string, defs: readonly SettingDef[], values: Readonly<Record<string, unknown>>, out: GateProblem[]): void {
  for (const def of defs) {
    if (def.type !== 'image_picker') continue;
    const value = values[def.id];
    const src = typeof value === 'object' && value !== null && 'src' in value && typeof value.src === 'string' ? value.src : undefined;
    const name = src === undefined ? undefined : ownAssetOf(src);
    if (name === undefined) continue;
    const file = `assets/${name}`;
    if (Object.hasOwn(model.theme.binaries, file) || Object.hasOwn(model.theme.files, file)) continue;
    out.push(problem(
      'b4.image_missing',
      path,
      `${owner} sets the image "${def.id}" to ${src ?? ''}, but the theme has no file ${file}. Make the picture first (generate_images with out "${file}"), or leave the setting empty.`,
      `${owner}: الصورة "${def.id}" قيمتها ${src ?? ''} ولا يوجد في الثيم ملف ${file}. أنشئ الصورة أولًا (generate_images والمخرج "${file}") أو اترك الإعداد فارغًا.`,
    ));
  }
}

function checkTemplateSettings(model: ThemeModel, schemas: ReadonlyMap<string, SectionSchema>, out: GateProblem[]): void {
  const sources: { readonly path: string; readonly sections: readonly (readonly [string, ReadableSection])[] }[] = [];
  for (const [path, file] of model.json) {
    if (!file.ok || !path.startsWith('templates/')) continue;
    const parsed = templateFile.safeParse(file.value);
    if (parsed.success) sources.push({ path, sections: Object.entries(parsed.data.sections) });
  }
  const data = settingsData.safeParse(jsonOf(model, 'config/settings_data.json'));
  if (data.success) {
    sources.push({ path: 'config/settings_data.json', sections: Object.entries(data.data.current.sections).map(([name, s]) => [name, { ...s, type: name }] as const) });
  }
  for (const source of sources) {
    for (const [id, instance] of source.sections) {
      const type = instance.type ?? '';
      const schema = schemas.get(type);
      if (schema === undefined) continue;
      const defined = new Set(schema.settings.map((s) => s.id));
      for (const key of Object.keys(instance.settings)) {
        if (!defined.has(key)) {
          out.push(problem('b4.setting_undefined', source.path, `section "${id}" sets "${key}", which the schema of "${type}" does not define.`, `القسم "${id}" يضبط "${key}" وهو غير معرَّف في مخطط "${type}".`));
        }
      }
      missingPictures(model, source.path, `section "${id}"`, schema.settings, instance.settings, out);
      for (const [blockId, block] of Object.entries(instance.blocks)) {
        const defs = schema.blocks.find((b) => b.type === block.type)?.settings ?? [];
        missingPictures(model, source.path, `block "${blockId}" of section "${id}"`, defs, block.settings, out);
      }
    }
  }
}

export function checkSchemas(theme: GateTheme): GateProblem[] {
  const model = modelOf(theme);
  const out: GateProblem[] = [];
  const themeIds = themeSettingIds(model, out);
  const schemas = new Map<string, SectionSchema>();

  for (const file of model.liquidFiles) {
    const isSection = file.path.startsWith('sections/');
    const schema = isSection && file.error === undefined ? schemaOf(file, out) : undefined;
    if (schema !== undefined) {
      schemas.set(file.path.slice('sections/'.length, -'.liquid'.length), schema);
      checkDefs(file.path, 'section', schema.settings, out);
      const blockTypes = new Set<string>();
      for (const block of schema.blocks) {
        if (blockTypes.has(block.type)) out.push(problem('b4.setting_duplicate', file.path, `the block type "${block.type}" is declared twice.`, `نوع الكتلة "${block.type}" معرَّف مرتين.`));
        blockTypes.add(block.type);
        reservedBlock(file.path, block, out);
        checkDefs(file.path, `block "${block.type}"`, block.settings, out);
      }
    }
    if (file.templates === undefined) continue;

    const sectionIds = new Set(schema?.settings.map((s) => s.id));
    const blockIds = new Set(schema?.blocks.flatMap((b) => b.settings.map((s) => s.id)));
    const reported = new Set<string>();
    for (const use of variablesUsed(model.liquid, file.templates)) {
      const path = use.path;
      let setting: string | undefined;
      let defined: ReadonlySet<string> | undefined;
      let label: string;
      if (path[0] === 'settings' && path[1] !== undefined) {
        setting = path[1];
        defined = themeIds;
        label = 'settings';
      } else if (path[0] === 'section' && path[1] === 'settings' && path[2] !== undefined && isSection && schema !== undefined) {
        setting = path[2];
        defined = sectionIds;
        label = 'section.settings';
      } else if (path[0] === 'block' && path[1] === 'settings' && path[2] !== undefined && isSection && schema !== undefined) {
        setting = path[2];
        defined = blockIds;
        label = 'block.settings';
      } else continue;
      if (defined === undefined || defined.has(setting) || reported.has(`${label}.${setting}`)) continue;
      reported.add(`${label}.${setting}`);
      out.push(problem('b4.setting_undefined', file.path, `${label}.${setting} is read but no schema defines "${setting}".`, `يُقرأ ${label}.${setting} ولا يعرّف أي مخطط الإعداد "${setting}".`, use.line));
    }
  }
  checkTemplateSettings(model, schemas, out);
  return out;
}
