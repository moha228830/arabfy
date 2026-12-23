// One theme version, ready to render (spec §11.6): a liquidjs engine that knows
// only the contract's tags and filters and reads only this theme's files from
// memory, plus the parsed templates, schemas and locale files of that version.
// A version never changes, so everything here is cached for its lifetime.
import { Liquid, type Template } from 'liquidjs';
import { ALLOWED_FILTERS, ALLOWED_TAGS, LIMITS, type Locale } from '../../domain/contract.ts';
import type { ThemeSource } from '../../domain/render-types.ts';
import type { ThemeAccess } from './env.ts';
import { liquidAbort } from './errors.ts';
import { registerEngineFilters } from './filters.ts';
import { SNIPPET_DIR, ThemeFs } from './memory-fs.ts';
import { outputEscape } from './safe.ts';
import { CaptureTag, FormTag, PaginateTag, SchemaTag, StyleTag } from './tags-block.ts';
import { depthLimitedRender, SectionTag, SectionsTag } from './tags-section.ts';
import {
  readJson,
  sectionSchema,
  staticSectionInstance,
  templateJson,
  themeSettings,
  type Obj,
  type SectionInstance,
  type SectionSchema,
  type TemplateJson,
} from './theme-files.ts';
import { z } from 'zod';

export interface LiquidLimits {
  readonly renderLimit: number;
  readonly memoryLimit: number;
  readonly parseLimit: number;
}

export const DEFAULT_LIQUID_LIMITS: LiquidLimits = {
  renderLimit: LIMITS.liquidRenderLimitMs,
  memoryLimit: LIMITS.liquidMemoryLimit,
  parseLimit: LIMITS.liquidParseLimit,
};

export interface ParsedSection {
  readonly file: string;
  readonly templates: Template[];
  readonly schema: SectionSchema;
}

const NAME = /^[\p{L}\p{N}_.-]+$/u;
/** A bare `collections` (a loop, an assign, a paginate), not `collections['x']` or `collections.x`. */
/** A template that reads the `suggested` flag of a product, collection or page draws its own «مقترح» badge (docs/spec/theme-liquid.md). */
const READS_SUGGESTED = /(?:\.|\[\s*['"])suggested\b/u;
const BARE_COLLECTIONS = /(?:\bin|\bpaginate|[=:,(])\s*collections(?![\w.[-])/u;

const isAllowed = (list: readonly string[], name: string): boolean => list.includes(name);

function createLiquid(files: ThemeSource, limits: LiquidLimits): Liquid {
  const liquid = new Liquid({
    fs: new ThemeFs(files),
    root: [SNIPPET_DIR],
    partials: [SNIPPET_DIR],
    layouts: [SNIPPET_DIR],
    extname: '.liquid',
    relativeReference: false,
    cache: 256,
    ownPropertyOnly: true,
    outputEscape,
    strictFilters: true,
    strictVariables: false,
    timezoneOffset: 0,
    renderLimit: limits.renderLimit,
    memoryLimit: limits.memoryLimit,
    parseLimit: limits.parseLimit,
  });
  // Only the contract's tags and filters exist (§11.3): anything else is "not found".
  const render = liquid.tags.render;
  for (const name of Object.keys(liquid.tags)) if (!isAllowed(ALLOWED_TAGS, name)) delete liquid.tags[name];
  for (const name of Object.keys(liquid.filters)) if (!isAllowed(ALLOWED_FILTERS, name)) delete liquid.filters[name];
  if (render !== undefined) liquid.registerTag('render', depthLimitedRender(render));
  liquid.registerTag('capture', CaptureTag);
  liquid.registerTag('schema', SchemaTag);
  liquid.registerTag('style', StyleTag);
  liquid.registerTag('form', FormTag);
  liquid.registerTag('paginate', PaginateTag);
  liquid.registerTag('section', SectionTag);
  liquid.registerTag('sections', SectionsTag);
  registerEngineFilters(liquid);
  return liquid;
}

export class ThemeEngine implements ThemeAccess {
  readonly themeVersionId: string;
  readonly liquid: Liquid;
  readonly usesBareCollections: boolean;
  readonly readsSuggested: boolean;
  private readonly files: ThemeSource;
  private readonly layoutCache: { templates: Template[] | undefined } = { templates: undefined };
  private readonly sectionCache = new Map<string, ParsedSection>();
  private readonly templateCache = new Map<string, TemplateJson>();
  private readonly localeCache = new Map<Locale, unknown>();
  private readonly themeValues = new Map<Locale, { settings: Obj; statics: Obj }>();

  constructor(themeVersionId: string, files: ThemeSource, limits: LiquidLimits) {
    this.themeVersionId = themeVersionId;
    this.files = files;
    this.liquid = createLiquid(files, limits);
    this.usesBareCollections = Object.entries(files).some(([path, text]) => path.endsWith('.liquid') && BARE_COLLECTIONS.test(text));
    this.readsSuggested = Object.entries(files).some(([path, text]) => path.endsWith('.liquid') && READS_SUGGESTED.test(text));
  }

  private read(path: string): string | undefined {
    return Object.hasOwn(this.files, path) ? this.files[path] : undefined;
  }

  private parse(path: string): Template[] {
    const text = this.read(path);
    if (text === undefined) throw liquidAbort(`${path}: file not found`, path);
    return this.liquid.parse(text, path);
  }

  layout(): Template[] {
    this.layoutCache.templates ??= this.parse('layout/theme.liquid');
    return this.layoutCache.templates;
  }

  /** `templates/<name>.json`, or undefined when the theme has no such template. */
  template(name: string): TemplateJson | undefined {
    const cached = this.templateCache.get(name);
    if (cached !== undefined) return cached;
    const path = `templates/${name}.json`;
    const text = NAME.test(name) ? this.read(path) : undefined;
    if (text === undefined) return undefined;
    const parsed = readJson(text, templateJson, path);
    this.templateCache.set(name, parsed);
    return parsed;
  }

  section(type: string): ParsedSection {
    const cached = this.sectionCache.get(type);
    if (cached !== undefined) return cached;
    const file = `sections/${type}.liquid`;
    if (!NAME.test(type)) throw liquidAbort(`${file}: not a valid section name`, file);
    const templates = this.parse(file);
    const schemaTag = templates.find((t): t is SchemaTag => t instanceof SchemaTag);
    const schema = schemaTag === undefined ? { settings: [], blocks: [] } : readJson(schemaTag.text, sectionSchema, `${file} {% schema %}`);
    const parsed = { file, templates, schema };
    this.sectionCache.set(type, parsed);
    return parsed;
  }

  private values(locale: Locale): { settings: Obj; statics: Obj } {
    const cached = this.themeValues.get(locale);
    if (cached !== undefined) return cached;
    const values = themeSettings(this.read('config/settings_data.json'), this.read('config/settings_schema.json'), locale, this.themeVersionId);
    this.themeValues.set(locale, values);
    return values;
  }

  settings(locale: Locale): Obj {
    return this.values(locale).settings;
  }

  staticSection(name: string, locale: Locale): SectionInstance {
    return staticSectionInstance(this.values(locale).statics, name);
  }

  translations(locale: Locale): unknown {
    if (this.localeCache.has(locale)) return this.localeCache.get(locale);
    const path = `locales/${locale}.json`;
    const text = this.read(path);
    const tree = text === undefined ? {} : readJson(text, z.record(z.string(), z.unknown()), path);
    this.localeCache.set(locale, tree);
    return tree;
  }
}
