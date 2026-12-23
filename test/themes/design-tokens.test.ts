// DSN-1 (spec 11.8, docs/spec/design-system.md section 2): the base theme speaks only through tokens. Every token of the
// contract exists; every var() the theme reads is defined; no section, snippet or rule outside :root carries a literal
// colour, font family or font size; and the stylesheet uses logical properties only, so one file serves right-to-left and
// left-to-right. The budgets of the contract (CSS 60 KB, JS 25 KB) are checked here too. DSN_THEME_DIR points the test at
// another theme folder: it is how the test was seen failing against the old base theme.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.env['DSN_THEME_DIR'] ?? join(process.cwd(), 'themes', 'base');

async function files(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(ROOT, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !/\.(liquid|json|css|js)$/u.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    out[relative(ROOT, path).split(sep).join('/')] = await readFile(path, 'utf8');
  }
  return out;
}

/** The CSS with comments removed and the :root blocks (where tokens are defined) cut out. */
function withoutRoot(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|\n):root[^{]*\{[^}]*\}/gu, '$1');
}

const CONTRACT_TOKENS = [
  '--c-bg', '--c-surface', '--c-text', '--c-muted', '--c-primary', '--c-on-primary', '--c-accent', '--c-border', '--c-inverse-bg', '--c-inverse-text',
  '--font-body', '--font-heading',
  '--t-display', '--t-h1', '--t-h2', '--t-h3', '--t-body', '--t-small', '--t-eyebrow',
  '--s-1', '--s-2', '--s-3', '--s-4', '--s-5', '--s-6', '--s-7', '--s-8', '--s-9', '--s-10',
  '--section-y', '--container', '--gutter',
  '--radius', '--radius-pill', '--shadow-1', '--shadow-2', '--shadow-3', '--card-ratio', '--ease', '--dur-1', '--dur-2',
];

describe('design tokens (DSN-1)', () => {
  it('defines every token of the contract, in the stylesheet or in the layout style the settings feed', async () => {
    const all = await files();
    const defined = `${all['assets/theme.css'] ?? ''}\n${all['layout/theme.liquid'] ?? ''}`;
    const missing = CONTRACT_TOKENS.filter((token) => !new RegExp(`${token}\\s*:`, 'u').test(defined));
    expect(missing).toEqual([]);
  });

  it('reads no token that nothing defines', async () => {
    const all = await files();
    const sources = Object.entries(all).filter(([name]) => /\.(css|liquid)$/u.test(name));
    const defined = new Set<string>();
    for (const [, text] of sources) for (const match of text.matchAll(/(--[a-z0-9-]+)\s*:/gu)) defined.add(match[1] ?? '');
    // A var() with a fallback (the JS-set --mx and --my) is allowed to be undefined.
    const undefinedUses: string[] = [];
    for (const [name, text] of sources) for (const match of text.matchAll(/var\((--[a-z0-9-]+)\)/gu)) if (!defined.has(match[1] ?? '')) undefinedUses.push(`${name}: ${match[1]}`);
    expect(undefinedUses).toEqual([]);
  });

  it('has no literal colour outside :root: not in a rule, a section or a snippet', async () => {
    const all = await files();
    const literal = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\bhwb\(|\blab\(|\boklch\(/u;
    const offenders: string[] = [];
    for (const line of withoutRoot(all['assets/theme.css'] ?? '').split('\n')) if (literal.test(line)) offenders.push(`theme.css: ${line.trim().slice(0, 90)}`);
    for (const [name, text] of Object.entries(all)) {
      if (!/^(sections|snippets)\/.*\.liquid$/u.test(name)) continue;
      // Anchors (href="#id", url(#id)) are not colours; strip them before looking.
      const plain = text.replace(/(href|for|aria-[a-z]+)="[^"]*"/gu, '').replace(/\{%-?[\s\S]*?-?%\}|\{\{[\s\S]*?\}\}/gu, '');
      if (literal.test(plain)) offenders.push(name);
    }
    expect(offenders).toEqual([]);
  });

  it('names no font family and no pixel or literal font size outside :root', async () => {
    const all = await files();
    const css = withoutRoot(all['assets/theme.css'] ?? '');
    const offenders: string[] = [];
    for (const match of css.matchAll(/font-family\s*:\s*([^;}]+)/gu)) if (!/^var\(--font-(body|heading)\)$/u.test((match[1] ?? '').trim())) offenders.push(`font-family: ${match[1]}`);
    for (const match of css.matchAll(/font-size\s*:\s*([^;}]+)/gu)) {
      const value = (match[1] ?? '').trim();
      if (!/^(var\(--t-[a-z0-9-]+\)|inherit|[0-9.]+em|[0-9.]+%)$/u.test(value)) offenders.push(`font-size: ${value}`);
    }
    for (const [name, text] of Object.entries(all)) if (/^(sections|snippets)\/.*\.liquid$/u.test(name) && /font-(family|size)\s*:/u.test(text)) offenders.push(name);
    expect(offenders).toEqual([]);
  });

  it('uses logical properties only: no left, right, top, bottom, float or physical margin, padding, border, radius or text-align', async () => {
    const all = await files();
    const css = withoutRoot(all['assets/theme.css'] ?? '');
    // overflow-x and scroll-snap-type: x stay allowed: their logical forms (overflow-inline) are not in the browsers stores run on yet,
    // and the axis they name is the same in both directions.
    const physical =
      /(^|[\s{;])(left|right|top|bottom|float)\s*:|(margin|padding|border)-(left|right|top|bottom)\b|border-(top|bottom)-(left|right)-radius|text-align\s*:\s*(left|right)|(?<![-\w(])(min-|max-)?(width|height)\s*:/u;
    const offenders = css.split('\n').filter((line) => physical.test(line)).map((line) => line.trim().slice(0, 90));
    expect(offenders).toEqual([]);
  });

  it('keeps the stylesheet within 60 KB and the script within 25 KB', async () => {
    const all = await files();
    expect(Buffer.byteLength(all['assets/theme.css'] ?? '')).toBeLessThanOrEqual(60 * 1024);
    expect(Buffer.byteLength(all['assets/theme.js'] ?? '')).toBeLessThanOrEqual(25 * 1024);
  });
});
