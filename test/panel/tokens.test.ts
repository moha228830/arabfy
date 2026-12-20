// The owner's rule: a merchant must not feel they changed products. So the panel wears the page's
// own tokens and fonts. The tokens are written out once for the panel (a build cannot read the
// page's inline <style>), and this test holds each one to its source, so the two cannot drift.
import { readFile, access } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const WEB = fileURLToPath(new URL('../../apps/web/', import.meta.url));
const PANEL = fileURLToPath(new URL('../../apps/panel/src/styles/', import.meta.url));

const withoutComments = (css: string): string => css.replaceAll(/\/\*[\s\S]*?\*\//gu, '');
const squash = (value: string): string => value.replaceAll(/\s+/gu, ' ').trim();

/** The custom properties of every plain `:root { ... }` rule, in order: a later rule wins, as it does in the browser. */
function rootProperties(css: string): Map<string, string> {
  const clean = withoutComments(css);
  const merged = new Map<string, string>();
  for (const rule of clean.matchAll(/(?:^|\})\s*:root\s*\{([^}]*)\}/gu)) {
    for (const m of (rule[1] ?? '').matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);?/gu)) merged.set(m[1] ?? '', squash(m[2] ?? ''));
  }
  return merged;
}

/** What the page really uses: its inline <style> first, then every sheet it links, in the order it links them. */
async function sources(): Promise<Map<string, string>> {
  const html = await readFile(`${WEB}index.html`, 'utf8');
  const merged = rootProperties(html.slice(html.indexOf('<style>') + '<style>'.length, html.indexOf('</style>')));
  const sheets = [...html.matchAll(/<link rel="stylesheet" href="\/([a-z0-9-]+\.css)"/gu)].map((m) => m[1] ?? '');
  expect(sheets).toContain('sawiha-2026.css');
  for (const sheet of sheets) for (const [name, value] of rootProperties(await readFile(`${WEB}${sheet}`, 'utf8'))) merged.set(name, value);
  return merged;
}

const faces = (css: string): string[] => [...css.matchAll(/@font-face\{font-family:"(?:Estedad|Inter)"[^}]*\}/gu)].map((m) => squash(m[0]));

describe('the panel tokens', () => {
  it('are the page tokens, value for value', async () => {
    const mine = rootProperties(await readFile(`${PANEL}tokens.css`, 'utf8'));
    const page = await sources();
    expect(mine.size).toBeGreaterThan(40);
    for (const [name, value] of mine) expect(page.get(name), `${name} is not a token of the page`).toBe(value);
  });

  it('include the ones the screens are built from', async () => {
    const mine = rootProperties(await readFile(`${PANEL}tokens.css`, 'utf8'));
    for (const name of ['--ground', '--panel', '--panel-2', '--ink', '--ink-soft', '--rule', '--accent', '--accent-ink', '--accent-wash', '--on-accent', '--danger', '--ok', '--warn', '--ar', '--t-body', '--t-ui', '--t-h1', '--s1', '--s4', '--r-sm', '--r-md', '--r-full', '--shadow', '--lift', '--ease', '--dur']) {
      expect(mine.has(name), name).toBe(true);
    }
  });
});

describe('the panel fonts', () => {
  it('are the page fonts, loaded from the page’s own /fonts folder', async () => {
    const css = await readFile(`${PANEL}tokens.css`, 'utf8');
    const urls = [...css.matchAll(/url\(\s*["']?(\/fonts\/[a-z0-9-]+\.woff2)["']?\s*\)/gu)].map((m) => m[1] ?? '');
    expect(urls.length).toBeGreaterThanOrEqual(8);
    for (const url of urls) await expect(access(`${WEB}${url.slice(1)}`), url).resolves.toBeUndefined();
    const families = new Set([...css.matchAll(/font-family:\s*"([^"]+)"/gu)].map((m) => m[1]));
    expect(families).toEqual(new Set(['Estedad', 'Inter']));
  });

  it('are declared the way the page declares them: same weights, same ranges', async () => {
    const mine = await readFile(`${PANEL}tokens.css`, 'utf8');
    const page = await readFile(`${WEB}sawiha-2026.css`, 'utf8');
    expect(faces(mine).toSorted()).toEqual(faces(page).toSorted());
  });
});

describe('the panel styles', () => {
  it('use no physical direction: logical properties only, so the same CSS serves right to left and left to right', async () => {
    const css = withoutComments(await readFile(`${PANEL}panel.css`, 'utf8'));
    const physical = css.match(/(?:^|[;{\s])(?:margin|padding|border)-(?:left|right|top|bottom)\s*:|(?:^|[;{\s])(?:left|right)\s*:|text-align\s*:\s*(?:left|right)|float\s*:/gu);
    expect(physical).toBeNull();
  });
});
