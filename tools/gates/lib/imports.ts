// A small, careful scanner for the module specifiers a TypeScript file loads:
// `import … from '…'`, `import '…'`, `export … from '…'` and `import('…')`.
// It tokenizes first, so comments, strings, templates and regex literals can
// never be mistaken for imports.

export interface ImportRef {
  specifier: string;
  line: number;
}

export interface Token {
  kind: 'word' | 'string' | 'punct';
  text: string;
  line: number;
  /** A template literal's source between the backticks (its `text` is left empty: it is never a specifier). */
  raw?: string;
}

const WORD_START = /[\p{L}\p{N}_$]/u;

function endsValue(prev: Token | undefined): boolean {
  if (prev === undefined) return false;
  if (prev.kind === 'word' || prev.kind === 'string') return true;
  return prev.text === ')' || prev.text === ']' || prev.text === '}';
}

function skipRegex(source: string, start: number): number {
  let i = start + 1;
  let inClass = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') i += 2;
    else if (ch === '\n') return i;
    else if (ch === '[' || ch === ']') {
      inClass = ch === '[';
      i++;
    } else if (ch === '/' && !inClass) return i + 1;
    else i++;
  }
  return i;
}

function readQuoted(source: string, start: number): { end: number; value: string } {
  const quote = source[start];
  let i = start + 1;
  let value = '';
  while (i < source.length && source[i] !== quote) {
    if (source[i] === '\\') {
      value += source[i + 1] ?? '';
      i += 2;
    } else {
      value += source[i];
      i++;
    }
  }
  return { end: i + 1, value };
}

// A template literal is skipped whole. `${…}` is tracked by nesting depth so a
// backtick inside an expression does not end the literal early.
function skipTemplate(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length && source[i] !== '`') {
    if (source[i] === '\\') i += 2;
    else if (source[i] === '$' && source[i + 1] === '{') i = skipTemplateExpression(source, i + 2);
    else i++;
  }
  return i + 1;
}

function skipTemplateExpression(source: string, start: number): number {
  let depth = 1;
  let i = start;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '{') depth++;
    else if (ch === '}') depth--;
    else if (ch === '`') {
      i = skipTemplate(source, i);
      continue;
    }
    i++;
  }
  return i;
}

export function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let line = 1;
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1];
    if (ch === '\n') {
      line++;
      i++;
    } else if (/\s/u.test(ch)) {
      i++;
    } else if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (ch === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end === -1 ? source.length : end + 2;
      line += source.slice(i, stop).split('\n').length - 1;
      i = stop;
    } else if (ch === '"' || ch === "'") {
      const { end, value } = readQuoted(source, i);
      tokens.push({ kind: 'string', text: value, line });
      i = end;
    } else if (ch === '`') {
      const end = skipTemplate(source, i);
      tokens.push({ kind: 'string', text: '', line, raw: source.slice(i + 1, end - 1) });
      line += source.slice(i, end).split('\n').length - 1;
      i = end;
    } else if (ch === '/' && !endsValue(tokens.at(-1))) {
      i = skipRegex(source, i);
    } else if (WORD_START.test(ch)) {
      let end = i + 1;
      while (end < source.length && WORD_START.test(source[end] ?? '')) end++;
      tokens.push({ kind: 'word', text: source.slice(i, end), line });
      i = end;
    } else {
      tokens.push({ kind: 'punct', text: ch, line });
      i++;
    }
  }
  return tokens;
}

function isPunct(token: Token | undefined, text: string): boolean {
  return token?.kind === 'punct' && token.text === text;
}

function isWord(token: Token | undefined, text: string): boolean {
  return token?.kind === 'word' && token.text === text;
}

// Starting just after `import` or `export`, walks the clause (names, `*`, `as`,
// `{ … }`) and returns the string after `from`, or undefined when the
// statement has no such clause (for example `export const x = 1`).
function fromClause(tokens: Token[], start: number): Token | undefined {
  let i = start;
  for (;;) {
    const token = tokens[i];
    if (token === undefined) return undefined;
    if (isWord(token, 'from')) {
      const spec = tokens[i + 1];
      return spec?.kind === 'string' ? spec : undefined;
    }
    if (isPunct(token, '{')) {
      while (i < tokens.length && !isPunct(tokens[i], '}')) i++;
      i++;
    } else if (token.kind === 'word' || isPunct(token, '*') || isPunct(token, ',')) {
      i++;
    } else {
      return undefined;
    }
  }
}

export function scanImports(source: string): ImportRef[] {
  const tokens = tokenize(source);
  const found: ImportRef[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.kind !== 'word' || isPunct(tokens[i - 1], '.')) continue;
    const next = tokens[i + 1];
    if (token.text === 'import') {
      if (isPunct(next, '(') && tokens[i + 2]?.kind === 'string' && isPunct(tokens[i + 3], ')')) {
        found.push({ specifier: tokens[i + 2]?.text ?? '', line: token.line });
      } else if (next?.kind === 'string') {
        found.push({ specifier: next.text, line: token.line });
      } else if (!isPunct(next, '(') && !isPunct(next, '.')) {
        const spec = fromClause(tokens, i + 1);
        if (spec !== undefined) found.push({ specifier: spec.text, line: token.line });
      }
    } else if (token.text === 'export') {
      const spec = fromClause(tokens, i + 1);
      if (spec !== undefined) found.push({ specifier: spec.text, line: token.line });
    }
  }
  return found;
}
