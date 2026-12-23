// Page composition (spec §11.1, docs/spec/theme-liquid.md): the template's
// sections in order, each in its wrapper, then the layout around them.
import { Context } from 'liquidjs';
import { APP_BLOCK_TYPE, LIMITS, type Locale } from '../../domain/contract.ts';
import { RenderAbort, liquidAbort } from './errors.ts';
import type { ThemeEngine } from './engine.ts';
import { registerEnv, type RenderEnv } from './env.ts';
import { buildGlobals } from './globals.ts';
import { escapeHtml, SafeHtml } from './safe.ts';
import { resolveSettings, type Obj, type SectionInstance } from './theme-files.ts';

interface SectionSpec {
  readonly id: string;
  readonly instance: SectionInstance;
  readonly file: string;
}

function blockObjects(spec: SectionSpec, schema: ReturnType<ThemeEngine['section']>['schema'], locale: Locale, themeVersionId: string): Obj[] {
  const { instance } = spec;
  const order = instance.block_order ?? Object.keys(instance.blocks);
  return order.flatMap((blockId) => {
    const block = Object.hasOwn(instance.blocks, blockId) ? instance.blocks[blockId] : undefined;
    if (block === undefined) throw liquidAbort(`${spec.file}: block_order names the unknown block "${blockId}" in section "${spec.id}"`, spec.file);
    // The place an app fills later (spec 15.1) is nothing in this version: no theme can draw it, count it or trip over it.
    if (block.type === APP_BLOCK_TYPE) return [];
    // Hidden by the merchant in the theme editor.
    if (block.disabled === true) return [];
    const defs = schema.blocks.find((b) => b.type === block.type)?.settings ?? [];
    return [{ id: blockId, type: block.type, settings: resolveSettings(defs, block.settings, spec.file, locale, themeVersionId) }];
  });
}

/** One section: scope with `section`, rendered under the page's shared context and limits. */
async function renderSection(engine: ThemeEngine, env: RenderEnv, ctx: Context, spec: SectionSpec): Promise<string> {
  if (env.depth >= LIMITS.renderDepth) throw liquidAbort(`section "${spec.id}": nesting depth limit of ${LIMITS.renderDepth} reached`);
  const parsed = engine.section(spec.instance.type);
  const section = {
    id: spec.id,
    type: spec.instance.type,
    settings: resolveSettings(parsed.schema.settings, spec.instance.settings, parsed.file, env.request.locale, engine.themeVersionId),
    blocks: blockObjects(spec, parsed.schema, env.request.locale, engine.themeVersionId),
  };
  env.depth += 1;
  ctx.push({ section });
  try {
    const inner: unknown = await engine.liquid.render(parsed.templates, ctx);
    return `<div id="section-${escapeHtml(spec.id)}" class="section section-${escapeHtml(spec.instance.type)}">${String(inner)}</div>`;
  } finally {
    ctx.pop();
    env.depth -= 1;
  }
}

function checkSize(html: string): void {
  const bytes = Buffer.byteLength(html, 'utf8');
  if (bytes > LIMITS.outputBytes) throw new RenderAbort({ kind: 'output_too_large', bytes });
}

export async function composePage(engine: ThemeEngine, env: RenderEnv): Promise<string> {
  const { request } = env;
  const template = engine.template(request.template);
  if (template === undefined) throw new RenderAbort({ kind: 'missing_template', template: request.template });

  const globals = buildGlobals(env);
  registerEnv(globals, env);
  // The locale feeds the `date` filter; the options object is a copy, so the shared engine stays untouched.
  const ctx = new Context({}, { ...engine.liquid.options, locale: request.locale }, { globals }, { liquid: engine.liquid });
  env.sectionRenderer = {
    renderStatic: (staticCtx, name) =>
      renderSection(engine, env, staticCtx, { id: name, instance: engine.staticSection(name, request.locale), file: `sections/${name}.liquid` }),
  };

  let content = '';
  for (const id of template.order) {
    const instance = Object.hasOwn(template.sections, id) ? template.sections[id] : undefined;
    if (instance === undefined) {
      throw liquidAbort(`templates/${request.template}.json: order names the unknown section "${id}"`, `templates/${request.template}.json`);
    }
    // Hidden by the merchant: neither the section nor its wrapper is drawn.
    if (instance.disabled === true) continue;
    content += await renderSection(engine, env, ctx, { id, instance, file: `sections/${instance.type}.liquid` });
    checkSize(content);
  }

  ctx.push({ content_for_layout: new SafeHtml(content), content_for_header: new SafeHtml(request.head) });
  const page: unknown = await engine.liquid.render(engine.layout(), ctx);
  const html = String(page);
  checkSize(html);
  return html;
}
