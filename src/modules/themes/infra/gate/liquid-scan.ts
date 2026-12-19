// A token-level reading of one Liquid file (spec §11.5 b2, b3, b9). The checks
// that judge tags, outputs and the HTML around them read this instead of
// matching text: liquidjs' own tokenizer decides what is a tag, what is an
// output and what is literal HTML, so a `{% raw %}` or a `{% comment %}` body
// is never mistaken for code, and a tag inside `{% liquid %}` is seen.
import { Liquid, Tokenizer, TypeGuards, type TopLevelToken } from 'liquidjs';

/** liquidjs' own normalised options; the tokenizer needs them for delimiters and trimming. */
const OPTIONS = new Liquid().options;

/** The marker that stands for a Liquid tag or output inside the HTML skeleton. */
export const LIQUID_MARK = '\uE000';

export interface TagUse {
  readonly name: string;
  readonly args: string;
  readonly line: number;
}

export interface OutputUse {
  readonly content: string;
  readonly line: number;
}

export interface SchemaUse {
  readonly text: string;
  readonly line: number;
}

export interface LiquidScan {
  readonly file: string;
  readonly tags: readonly TagUse[];
  readonly outputs: readonly OutputUse[];
  /** The literal HTML of the file with a LIQUID_MARK where each tag or output stood. Schema bodies are left out. */
  readonly skeleton: string;
  readonly schemas: readonly SchemaUse[];
  /** The tokenizer could not read the file (an unclosed delimiter). */
  readonly error: string | undefined;
}

const rawText = (token: TopLevelToken): string => token.input.slice(token.begin, token.end);
const lineOf = (token: TopLevelToken): number => token.getPosition()[0] ?? 1;

/** What stands in the skeleton for a token that is not literal HTML: a mark, and its line breaks, so line numbers hold. */
const lines = (token: TopLevelToken): string => '\n'.repeat(rawText(token).split('\n').length - 1);

function scanTokens(tokens: readonly TopLevelToken[], file: string): LiquidScan {
  const tags: TagUse[] = [];
  const outputs: OutputUse[] = [];
  const schemas: SchemaUse[] = [];
  let skeleton = '';
  let commentDepth = 0;
  let schemaParts: string[] | undefined;
  let schemaLine = 1;

  for (const token of tokens) {
    if (TypeGuards.isTagToken(token)) {
      if (token.name === 'comment') {
        commentDepth += 1;
      } else if (token.name === 'endcomment') {
        commentDepth = Math.max(0, commentDepth - 1);
      } else if (commentDepth === 0 && token.name === 'schema' && schemaParts === undefined) {
        schemaParts = [];
        schemaLine = lineOf(token);
      } else if (commentDepth === 0 && token.name === 'endschema' && schemaParts !== undefined) {
        schemas.push({ text: schemaParts.join(''), line: schemaLine });
        schemaParts = undefined;
      } else if (commentDepth === 0 && schemaParts === undefined) {
        tags.push({ name: token.name, args: token.args, line: lineOf(token) });
        if (token.name === 'liquid') {
          for (const inner of token.tokenizer.readLiquidTagTokens(OPTIONS)) tags.push({ name: inner.name, args: inner.args, line: lineOf(token) });
        }
        skeleton += (token.name === 'style' ? '<style>' : token.name === 'endstyle' ? '</style>' : LIQUID_MARK) + lines(token);
        continue;
      } else if (schemaParts !== undefined) {
        schemaParts.push(rawText(token));
      }
      skeleton += lines(token);
      continue;
    }
    if (commentDepth > 0) {
      skeleton += lines(token);
    } else if (schemaParts !== undefined) {
      schemaParts.push(rawText(token));
      skeleton += lines(token);
    } else if (TypeGuards.isOutputToken(token)) {
      outputs.push({ content: token.content, line: lineOf(token) });
      skeleton += LIQUID_MARK + lines(token);
    } else {
      skeleton += rawText(token);
    }
  }
  return { file, tags, outputs, skeleton, schemas, error: schemaParts === undefined ? undefined : 'a {% schema %} tag is never closed' };
}

export function scanLiquid(file: string, source: string): LiquidScan {
  try {
    return scanTokens(new Tokenizer(source, undefined, file).readTopLevelTokens(OPTIONS), file);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { file, tags: [], outputs: [], skeleton: '', schemas: [], error: message };
  }
}

/** Whether the file outputs the variable by itself: `{{ name }}`, `{{ name | f }}` or `{% echo name %}`. */
export function outputsVariable(scan: LiquidScan, name: string): boolean {
  const own = new RegExp(`^\\s*${name}\\s*(\\||$)`, 'u');
  return scan.outputs.some((o) => own.test(o.content)) || scan.tags.some((t) => t.name === 'echo' && own.test(t.args));
}

/**
 * Names given to a snippet by `{% render 'name', a: 1, b: x %}`: the hash keys,
 * and the alias of `with x as y` / `for xs as y`. Inside the snippet these are
 * in scope without being theme objects. `with x` and `for xs` alone bind the
 * snippet's own name.
 */
export function renderTarget(args: string): { readonly snippet: string; readonly params: readonly string[] } | undefined {
  const named = /^\s*(['"])([^'"]+)\1(.*)$/su.exec(args);
  if (named === null) return undefined;
  const snippet = named[2] ?? '';
  const rest = named[3] ?? '';
  const params = new Set<string>();
  for (const m of rest.matchAll(/(?:^|[,\s])([A-Za-z_][\w-]*)\s*:/gu)) params.add(m[1] ?? '');
  const alias = /\bas\s+([A-Za-z_][\w-]*)/u.exec(rest);
  if (alias !== null) params.add(alias[1] ?? '');
  else if (/\b(?:with|for)\b/u.test(rest)) params.add(snippet);
  return { snippet, params: [...params] };
}
