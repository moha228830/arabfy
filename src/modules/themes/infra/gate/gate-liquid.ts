// The Liquid engine the static checks use (spec §11.5 b2, b3, b4). It is not
// the renderer's: it must READ every tag liquidjs knows and the engine's own
// tags, and must not refuse a tag the contract bans, because refusing is b3's
// job and b2 must not fail for the same cause. Names nobody defines get a
// do-nothing stand-in for the same reason. Nothing here renders anything.
import { Liquid, Tag, Value, evalQuotedToken, type Parser, type TagToken, type Template, type TopLevelToken, type ValueToken, TypeGuards } from 'liquidjs';
import { ALLOWED_FILTERS, ALLOWED_TAGS } from '../../domain/contract.ts';
import type { LiquidScan } from './liquid-scan.ts';

function readBody(token: TagToken, remain: TopLevelToken[], parser: Parser, end: string): Template[] {
  const body: Template[] = [];
  for (let next = remain.shift(); next !== undefined; next = remain.shift()) {
    if (TypeGuards.isTagToken(next) && next.name === end) return body;
    body.push(parser.parseToken(next, remain));
  }
  throw new Error(`tag ${token.getText()} is never closed`);
}

/** A tag with a body: only the body and the expressions in the tag line matter to the checks. */
abstract class BodyTag extends Tag {
  protected readonly body: Template[];
  protected values: ValueToken[] = [];

  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) {
    super(token, remain, liquid);
    this.readLine();
    this.body = readBody(token, remain, parser, `end${token.name}`);
  }

  protected abstract readLine(): void;

  render(): void {}

  *children(): Generator<unknown, Template[]> {
    yield* [];
    return this.body;
  }

  arguments(): Iterable<ValueToken> {
    return this.values;
  }
}

class StyleStub extends BodyTag {
  protected readLine(): void {}
}

class PaginateStub extends BodyTag {
  protected readLine(): void {
    this.values.push(this.tokenizer.readValueOrThrow());
    this.tokenizer.skipBlank();
    if (this.tokenizer.readIdentifier().content !== 'by') throw new Error('paginate: expected "by" after the list');
    this.tokenizer.skipBlank();
    this.values.push(this.tokenizer.readValueOrThrow());
  }
}

class FormStub extends BodyTag {
  protected readLine(): void {
    if (this.tokenizer.readQuoted() === undefined) throw new Error('form: expected the form type in quotes');
    for (;;) {
      this.tokenizer.skipBlank();
      if (this.tokenizer.peek() === ',') this.tokenizer.advance();
      this.tokenizer.skipBlank();
      const value = this.tokenizer.readValue();
      if (value === undefined) return;
      if (TypeGuards.isValueToken(value)) this.values.push(value);
    }
  }
}

/** `{% schema %}`: kept out of the template; the checks read its text from the scan. */
class SchemaStub extends Tag {
  constructor(token: TagToken, remain: TopLevelToken[], liquid: Liquid) {
    super(token, remain, liquid);
    for (let next = remain.shift(); next !== undefined; next = remain.shift()) {
      if (TypeGuards.isTagToken(next) && next.name === 'endschema') return;
    }
    throw new Error('tag {% schema %} is never closed');
  }

  render(): void {}
}

/** A tag that takes no body and whose line the checks do not need (`section`, and any name nobody defined). */
class FlatStub extends Tag {
  render(): void {}
}

type TagConstructor = new (token: TagToken, remain: TopLevelToken[], liquid: Liquid, parser: Parser) => Tag;

const ENGINE_TAGS: Readonly<Record<string, TagConstructor>> = {
  section: FlatStub,
  sections: FlatStub,
  schema: SchemaStub,
  style: StyleStub,
  paginate: PaginateStub,
  form: FormStub,
};

const CONTINUATIONS: ReadonlySet<string> = new Set(['else', 'elsif', 'when']);

export function createGateLiquid(scans: readonly LiquidScan[]): Liquid {
  const liquid = new Liquid({ strictFilters: false, strictVariables: false, ownPropertyOnly: true });
  for (const [name, stub] of Object.entries(ENGINE_TAGS)) liquid.registerTag(name, stub);
  const known = new Set(Object.keys(liquid.tags));
  const needsStand = (name: string): boolean => {
    if (known.has(name) || CONTINUATIONS.has(name)) return false;
    return !(name.startsWith('end') && known.has(name.slice(3)));
  };
  for (const scan of scans) {
    for (const tag of scan.tags) {
      if (!needsStand(tag.name)) continue;
      known.add(tag.name);
      liquid.registerTag(tag.name, FlatStub);
    }
  }
  return liquid;
}

export type ParsedFile = { readonly templates: Template[] } | { readonly error: string };

export function parseFile(liquid: Liquid, file: string, source: string): ParsedFile {
  try {
    return { templates: liquid.parse(source, file) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function childrenOf(template: Template): Template[] {
  if (template.children === undefined) return [];
  const steps = template.children(false, true);
  let step = steps.next();
  while (step.done !== true) step = steps.next();
  return step.value;
}

function* walk(templates: readonly Template[]): Generator<Template> {
  for (const template of templates) {
    yield template;
    yield* walk(childrenOf(template));
  }
}

export interface FilterUse {
  readonly name: string;
  readonly line: number;
}

/** Every filter applied in the file, wherever it sits: an output, an assign, an echo, a tag argument. */
export function filtersUsed(templates: readonly Template[]): FilterUse[] {
  const used: FilterUse[] = [];
  for (const template of walk(templates)) {
    if (template.arguments === undefined) continue;
    const line = template.token.getPosition()[0] ?? 1;
    for (const argument of template.arguments()) {
      if (argument instanceof Value) for (const filter of argument.filters) used.push({ name: filter.name, line });
    }
  }
  return used;
}

export interface VariableUse {
  /** Property path: ["section", "settings", "heading"]. A computed segment ends the path. */
  readonly path: readonly string[];
  readonly line: number;
  /** Not defined in the file itself: expected from the engine (or from a render argument, in a snippet). */
  readonly global: boolean;
}

export function variablesUsed(liquid: Liquid, templates: Template[]): VariableUse[] {
  const analysis = liquid.analyzeSync(templates, { partials: false });
  const globalAt = new Set(Object.values(analysis.globals).flatMap((uses) => uses.map((u) => `${String(u.location.row)}:${String(u.location.col)}`)));
  return Object.values(analysis.variables).flatMap((uses) =>
    uses.map((use): VariableUse => {
      const path: string[] = [];
      for (const segment of use.segments) {
        if (typeof segment !== 'string') break;
        path.push(segment);
      }
      return { path, line: use.location.row, global: globalAt.has(`${String(use.location.row)}:${String(use.location.col)}`) };
    }),
  );
}

export const isAllowedTag = (name: string): boolean => {
  if (CONTINUATIONS.has(name)) return true;
  const base = name.startsWith('end') ? name.slice(3) : name;
  return (ALLOWED_TAGS as readonly string[]).includes(base);
};

export const isAllowedFilter = (name: string): boolean => (ALLOWED_FILTERS as readonly string[]).includes(name);

export interface KeyUse {
  readonly key: string;
  readonly line: number;
}

/** The literal keys given to the `t` filter: `{{ 'cart.title' | t }}`. A key built at run time cannot be known and is left out. */
export function translationKeys(templates: readonly Template[]): KeyUse[] {
  const keys: KeyUse[] = [];
  for (const template of walk(templates)) {
    if (template.arguments === undefined) continue;
    const line = template.token.getPosition()[0] ?? 1;
    for (const argument of template.arguments()) {
      if (!(argument instanceof Value) || !argument.filters.some((f) => f.name === 't')) continue;
      const first = argument.initial.postfix[0];
      if (first !== undefined && TypeGuards.isQuotedToken(first)) keys.push({ key: evalQuotedToken(first), line });
    }
  }
  return keys;
}
