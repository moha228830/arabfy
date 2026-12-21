// The merchant's edit as data, checked and applied (spec 13.4, 11.4.1). An edit names the whole new state of
// the pages it touches (their sections in order, hidden or not, with values and blocks), the theme-wide
// values and the layout sections' values. It is checked against the theme's own schemas, and applying it
// rewrites only `templates/*.json` and `config/settings_data.json`: never Liquid, never a schema, never a
// locale. Values are merged into the stored ones, so a key the schema does not know is kept as it was.
import type { ThemeSource } from '../render-types.ts';
import type { EditorSetting, SectionSchemaView } from './schema.ts';
import { CORE_PREFIX, currentOf, isRecord, parseJson, sectionSchemas, buildEditorView } from './view.ts';
import { FILE_LIMIT, fits, imageKind } from './values.ts';

export interface BlockEdit {
  readonly id: string;
  readonly type: string;
  readonly settings: Readonly<Record<string, unknown>>;
}
export interface SectionEdit {
  readonly id: string;
  readonly type: string;
  readonly disabled?: boolean | undefined;
  readonly settings: Readonly<Record<string, unknown>>;
  /** Absent: the section's blocks stay as they are. */
  readonly blocks?: readonly BlockEdit[] | undefined;
}
export interface PageEdit {
  readonly template: string;
  readonly sections: readonly SectionEdit[];
}
export interface FixedEdit {
  readonly id: string;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly blocks?: readonly BlockEdit[] | undefined;
}
export interface ThemeEdit {
  readonly pages?: readonly PageEdit[] | undefined;
  readonly fixed?: readonly FixedEdit[] | undefined;
  readonly theme?: Readonly<Record<string, unknown>> | undefined;
}

export interface EditProblem {
  /** `value_invalid`, `section_type_unknown`, ... */
  readonly code: string;
  /** Where: `pages.index.hero.heading`, `theme.font_ar`. */
  readonly path: string;
}

export interface CheckContext {
  /** The `assets/<name>` paths of pictures uploaded and not yet part of a version. */
  readonly assets: ReadonlySet<string>;
}

export interface ApplyOptions {
  /** The id of the version being written: uploaded pictures are addressed under it. */
  readonly assetVersionId: string;
  /** The version the edit started from: pictures the theme already used move onto the new version. */
  readonly rebaseFrom?: string;
}

const ID = /^[a-z][a-z0-9_-]{0,39}$/u;
const MAX_SECTIONS = 40;
const MAX_BLOCKS = 50;

export const EDITABLE_FILES = /^(templates\/[^/]+\.json|config\/settings_data\.json)$/u;

function assetOf(value: unknown): string {
  const asset = isRecord(value) ? value['asset'] : undefined;
  return typeof asset === 'string' ? asset : '';
}

function checkSettings(defs: readonly EditorSetting[], values: Readonly<Record<string, unknown>>, path: string, ctx: CheckContext, out: EditProblem[]): void {
  for (const [id, value] of Object.entries(values)) {
    const def = defs.find((d) => d.id === id);
    if (def === undefined) out.push({ code: 'setting_unknown', path: `${path}.${id}` });
    else if (!fits(def, value)) out.push({ code: 'value_invalid', path: `${path}.${id}` });
    else if (def.type === 'image_picker' && imageKind(value) === 'asset' && !ctx.assets.has(assetOf(value))) out.push({ code: 'asset_unknown', path: `${path}.${id}` });
  }
}

function checkBlocks(schema: SectionSchemaView, blocks: readonly BlockEdit[], path: string, ctx: CheckContext, out: EditProblem[]): void {
  const limit = Math.min(schema.maxBlocks ?? MAX_BLOCKS, MAX_BLOCKS);
  if (blocks.length > limit) out.push({ code: 'blocks_too_many', path });
  const seen = new Set<string>();
  for (const block of blocks) {
    const here = `${path}.${block.id}`;
    const def = schema.blocks.find((b) => b.type === block.type);
    if (!ID.test(block.id) && !/^[A-Za-z0-9_-]{1,40}$/u.test(block.id)) out.push({ code: 'section_id_invalid', path: here });
    if (seen.has(block.id)) out.push({ code: 'section_duplicate', path: here });
    seen.add(block.id);
    if (def === undefined) out.push({ code: 'block_type_unknown', path: here });
    else checkSettings(def.settings, block.settings, here, ctx, out);
  }
}

function checkPage(files: ThemeSource, page: PageEdit, schemas: ReadonlyMap<string, SectionSchemaView>, ctx: CheckContext, out: EditProblem[]): void {
  const base = `pages.${page.template}`;
  const before = buildEditorView(files).pages.find((p) => p.template === page.template);
  if (before === undefined) {
    out.push({ code: 'page_unknown', path: base });
    return;
  }
  if (page.sections.length > MAX_SECTIONS) out.push({ code: 'too_many_sections', path: base });
  const seen = new Set<string>();
  for (const section of page.sections) {
    const path = `${base}.${section.id}`;
    if (!ID.test(section.id)) out.push({ code: 'section_id_invalid', path });
    if (seen.has(section.id)) out.push({ code: 'section_duplicate', path });
    seen.add(section.id);
    const schema = schemas.get(section.type);
    const existing = before.sections.find((s) => s.id === section.id);
    // A section that is not on the page yet must be one the editor offers: not main content, not a layout section.
    const addable = existing?.type === section.type || !section.type.startsWith(CORE_PREFIX);
    if (schema === undefined || !addable) {
      out.push({ code: 'section_type_unknown', path });
      continue;
    }
    if (existing !== undefined && existing.type !== section.type) out.push({ code: 'section_type_unknown', path });
    if (section.type.startsWith(CORE_PREFIX) && section.disabled === true) out.push({ code: 'core_hidden', path });
    checkSettings(schema.settings, section.settings, path, ctx, out);
    if (section.blocks !== undefined) checkBlocks(schema, section.blocks, path, ctx, out);
  }
  for (const old of before.sections) {
    if (old.core && !page.sections.some((s) => s.id === old.id && s.type === old.type)) out.push({ code: 'core_missing', path: `${base}.${old.id}` });
  }
}

export function checkEdit(files: ThemeSource, edit: ThemeEdit, ctx: CheckContext): readonly EditProblem[] {
  const out: EditProblem[] = [];
  const schemas = sectionSchemas(files);
  const view = buildEditorView(files);
  for (const page of edit.pages ?? []) checkPage(files, page, schemas, ctx, out);
  for (const fixed of edit.fixed ?? []) {
    const path = `fixed.${fixed.id}`;
    const schema = view.fixed.some((f) => f.id === fixed.id) ? schemas.get(fixed.id) : undefined;
    if (schema === undefined) {
      out.push({ code: 'fixed_unknown', path });
      continue;
    }
    checkSettings(schema.settings, fixed.settings, path, ctx, out);
    if (fixed.blocks !== undefined) checkBlocks(schema, fixed.blocks, path, ctx, out);
  }
  if (edit.theme !== undefined) checkSettings(view.theme.groups.flatMap((g) => g.settings), edit.theme, 'theme', ctx, out);
  if (out.length > 0) return out;
  const written = applyEdit(files, edit, { assetVersionId: '00000000-0000-4000-8000-000000000000' });
  for (const [path, text] of Object.entries(written)) {
    if (EDITABLE_FILES.test(path) && text !== files[path] && Buffer.byteLength(text, 'utf8') > FILE_LIMIT) out.push({ code: 'file_too_large', path });
  }
  return out;
}

// ---- applying -------------------------------------------------------------------------------------------

type Json = Record<string, unknown>;

function placed(value: unknown, options: ApplyOptions): unknown {
  if (isRecord(value) && typeof value['asset'] === 'string') {
    const { asset, ...rest } = value;
    return { src: `/assets/${options.assetVersionId}/${asset.replace(/^assets\//u, '')}`, ...rest };
  }
  return value;
}

function mergedSettings(old: unknown, next: Readonly<Record<string, unknown>>, options: ApplyOptions): Json {
  const merged: Json = isRecord(old) ? { ...old } : {};
  for (const [id, value] of Object.entries(next)) merged[id] = placed(value, options);
  return merged;
}

function blocksWritten(instance: Json, oldInstance: unknown, blocks: readonly BlockEdit[] | undefined, options: ApplyOptions): void {
  if (blocks === undefined) return;
  const old = isRecord(oldInstance) && isRecord(oldInstance['blocks']) ? oldInstance['blocks'] : {};
  const map: Json = {};
  for (const block of blocks) {
    const before = Object.hasOwn(old, block.id) ? old[block.id] : undefined;
    map[block.id] = { ...(isRecord(before) ? before : {}), type: block.type, settings: mergedSettings(isRecord(before) ? before['settings'] : undefined, block.settings, options) };
  }
  instance['blocks'] = map;
  instance['block_order'] = blocks.map((b) => b.id);
}

function pageWritten(text: string | undefined, page: PageEdit, options: ApplyOptions): string {
  const old = parseJson(text);
  const oldSections = isRecord(old) && isRecord(old['sections']) ? old['sections'] : {};
  const sections: Json = {};
  for (const section of page.sections) {
    const before = Object.hasOwn(oldSections, section.id) ? oldSections[section.id] : undefined;
    const instance: Json = { ...(isRecord(before) ? before : {}), type: section.type, settings: mergedSettings(isRecord(before) ? before['settings'] : undefined, section.settings, options) };
    if (section.disabled === true) instance['disabled'] = true;
    else delete instance['disabled'];
    blocksWritten(instance, before, section.blocks, options);
    sections[section.id] = instance;
  }
  return `${JSON.stringify({ ...(isRecord(old) ? old : {}), sections, order: page.sections.map((s) => s.id) }, null, 2)}\n`;
}

function dataWritten(files: ThemeSource, edit: ThemeEdit, options: ApplyOptions): string {
  const old = parseJson(files['config/settings_data.json']);
  const current: Json = { ...currentOf(files) };
  for (const [id, value] of Object.entries(edit.theme ?? {})) current[id] = placed(value, options);
  if (edit.fixed !== undefined && edit.fixed.length > 0) {
    const statics: Json = isRecord(current['sections']) ? { ...current['sections'] } : {};
    for (const fixed of edit.fixed) {
      const before = Object.hasOwn(statics, fixed.id) ? statics[fixed.id] : undefined;
      const instance: Json = { ...(isRecord(before) ? before : {}), settings: mergedSettings(isRecord(before) ? before['settings'] : undefined, fixed.settings, options) };
      blocksWritten(instance, before, fixed.blocks, options);
      statics[fixed.id] = instance;
    }
    current['sections'] = statics;
  }
  return `${JSON.stringify({ ...(isRecord(old) ? old : {}), current }, null, 2)}\n`;
}

/** The files after the edit: the same set, with only the touched json files rewritten. The edit must have passed `checkEdit`. */
export function applyEdit(files: ThemeSource, edit: ThemeEdit, options: ApplyOptions): ThemeSource {
  const out: Record<string, string> = { ...files };
  for (const page of edit.pages ?? []) out[`templates/${page.template}.json`] = pageWritten(files[`templates/${page.template}.json`], page, options);
  if (edit.theme !== undefined || (edit.fixed?.length ?? 0) > 0) out['config/settings_data.json'] = dataWritten(files, edit, options);
  if (options.rebaseFrom !== undefined) {
    const from = `/assets/${options.rebaseFrom}/`;
    const to = `/assets/${options.assetVersionId}/`;
    for (const path of Object.keys(out)) {
      const text = out[path];
      if (EDITABLE_FILES.test(path) && text !== undefined && text.includes(from)) out[path] = text.replaceAll(from, to);
    }
  }
  return out;
}
