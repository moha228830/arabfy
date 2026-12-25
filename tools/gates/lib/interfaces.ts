// Counts the methods each interface of a TypeScript file declares: members
// called like `name(…)`, `name<T>(…)` or typed as a function (`name: (…) => …`).
// Data fields are not counted, and neither are members an interface inherits.
// Built on the gates' tokenizer, so comments and strings never count.
import { tokenize, type Token } from './imports.ts';

export interface InterfaceMethods {
  readonly name: string;
  readonly line: number;
  readonly methods: number;
}

const OPEN = new Set(['{', '(', '[']);
const CLOSE = new Set(['}', ')', ']']);
/** A token after which the next line still belongs to the same member. */
const CONTINUES = new Set(['|', '&', ':', '<', '(', '[', ',', '?']);

function continues(tokens: readonly Token[], at: number): boolean {
  const prev = tokens[at];
  if (prev?.kind !== 'punct') return false;
  if (prev.text === '>' && tokens[at - 1]?.text === '=') return true;
  if (prev.text === '=') return true;
  return CONTINUES.has(prev.text);
}

function isMethod(tokens: readonly Token[], at: number): boolean {
  let i = at;
  if (tokens[i]?.text === 'readonly' && tokens[i + 1]?.kind === 'word') i++;
  if (tokens[i]?.kind !== 'word') return false;
  i++;
  if (tokens[i]?.text === '?') i++;
  const next = tokens[i]?.text;
  if (next === '(' || next === '<') return true;
  return next === ':' && tokens[i + 1]?.text === '(';
}

/** Counts the methods of the body that opens at `open` (a `{`); returns the count and the index after the body. */
function countBody(tokens: readonly Token[], open: number): { methods: number; end: number } {
  let depth = 0;
  let methods = 0;
  for (let i = open; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) break;
    if (token.kind === 'punct' && OPEN.has(token.text)) depth++;
    else if (token.kind === 'punct' && CLOSE.has(token.text)) {
      depth--;
      if (depth === 0) return { methods, end: i + 1 };
    } else if (depth === 1 && token.kind === 'word') {
      const prev = tokens[i - 1];
      const starts = i === open + 1 || prev?.text === ';' || (prev !== undefined && prev.line < token.line && !continues(tokens, i - 1));
      if (starts && isMethod(tokens, i)) methods++;
    }
  }
  return { methods, end: tokens.length };
}

export function interfaceMethods(source: string): InterfaceMethods[] {
  const tokens = tokenize(source);
  const found: InterfaceMethods[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const name = tokens[i + 1];
    if (token?.kind !== 'word' || token.text !== 'interface' || name?.kind !== 'word') continue;
    let open = i + 2;
    while (open < tokens.length && tokens[open]?.text !== '{') open++;
    const { methods, end } = countBody(tokens, open);
    found.push({ name: name.text, line: name.line, methods });
    i = end - 1;
  }
  return found;
}
