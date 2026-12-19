// What b9 looks for in a theme's JavaScript: ways to run code that did not
// come from the file (eval, new Function, a string given to a timer), and ways
// to install a service worker. The CSP refuses all of these at run time; this
// is the earlier, clearer answer. It reads the file as code: comments are
// dropped and the inside of strings is blanked, so a word in a comment or a
// string does not count. It is a scanner, not a parser, and says so: a
// determined writer can hide a call from it, which is why the CSP exists.

export type JsFindingKind = 'eval' | 'service_worker' | 'string_timer';

export interface JsFinding {
  readonly kind: JsFindingKind;
  readonly detail: string;
  readonly line: number;
}

/** A `/` after one of these starts a regular expression; after anything else it divides. */
const REGEX_AFTER = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await))\s*$/u;

interface Cleaned {
  /** Comments gone, strings and regex bodies blanked (quotes kept). */
  readonly code: string;
  /** Comments gone, strings kept. */
  readonly withStrings: string;
}

function clean(source: string): Cleaned {
  let code = '';
  let kept = '';
  let i = 0;
  const both = (text: string): void => {
    code += text;
    kept += text;
  };
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i += 1;
    } else if (ch === '/' && next === '*') {
      const close = source.indexOf('*/', i + 2);
      const stop = close === -1 ? source.length : close + 2;
      both(source.slice(i, stop).replace(/[^\n]/gu, ' '));
      i = stop;
    } else if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < source.length && source[j] !== ch) j += source[j] === '\\' ? 2 : 1;
      const body = source.slice(i + 1, j);
      code += `${ch}${body.replace(/[^\n]/gu, ' ')}${ch}`;
      kept += source.slice(i, j + 1);
      i = j + 1;
    } else if (ch === '/' && REGEX_AFTER.test(code.slice(-24))) {
      let j = i + 1;
      let inClass = false;
      while (j < source.length && (inClass || source[j] !== '/') && source[j] !== '\n') {
        if (source[j] === '\\') j += 1;
        else if (source[j] === '[') inClass = true;
        else if (source[j] === ']') inClass = false;
        j += 1;
      }
      code += `/${' '.repeat(Math.max(0, j - i - 1))}/`;
      kept += source.slice(i, j + 1);
      i = j + 1;
    } else {
      both(ch);
      i += 1;
    }
  }
  return { code, withStrings: kept };
}

const RULES: readonly { readonly kind: JsFindingKind; readonly on: 'code' | 'withStrings'; readonly pattern: RegExp; readonly detail: string }[] = [
  { kind: 'eval', on: 'code', pattern: /(?<![\w$])eval\b/gu, detail: 'eval' },
  { kind: 'eval', on: 'code', pattern: /\bnew\s+Function\b|(?<![\w$.])Function\s*\(/gu, detail: 'new Function' },
  { kind: 'eval', on: 'withStrings', pattern: /\[\s*["'`](?:eval|Function)["'`]\s*\]/gu, detail: 'eval or Function reached by name' },
  { kind: 'service_worker', on: 'code', pattern: /\bserviceWorker\s*\.\s*register\b/gu, detail: 'serviceWorker.register' },
  { kind: 'service_worker', on: 'code', pattern: /\bimportScripts\b/gu, detail: 'importScripts' },
  { kind: 'string_timer', on: 'code', pattern: /\bset(?:Timeout|Interval)\s*\(\s*["'`]/gu, detail: 'a string passed to setTimeout/setInterval' },
];

export function scanJs(source: string): JsFinding[] {
  const text = clean(source);
  const findings: JsFinding[] = [];
  for (const rule of RULES) {
    const subject = rule.on === 'code' ? text.code : text.withStrings;
    for (const m of subject.matchAll(rule.pattern)) {
      findings.push({ kind: rule.kind, detail: rule.detail, line: 1 + (subject.slice(0, m.index).match(/\n/gu)?.length ?? 0) });
    }
  }
  return findings;
}
