// THM-10 (spec 11.2): the reference themes of contract 1 render exactly what
// was committed. Three small themes under fixtures/contract/<name>/ use every
// kind of object, filter, tag, form, section and block the contract promises;
// each page renders with the sample store in both languages, and the output is
// compared with fixtures/contract/expected/<name>/<case>.<locale>.html. A
// difference fails the test with the lines that differ.
//
// Rewriting the expected files is a decision, not an accident: run
//
//   docker compose run --rm -e ARABFY_UPDATE_CONTRACT=1 dev pnpm vitest run test/themes/contract.test.ts
//
// read `git diff test/themes/fixtures/contract/expected`, and commit what you
// meant. The switch does nothing when CI is set, and in CI it fails the run.
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCALES, type Locale } from '../../src/modules/themes/domain/contract.ts';
import type { ThemeSource } from '../../src/modules/themes/domain/render-types.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest } from '../support/fake-storefront.ts';

const ROOT = fileURLToPath(new URL('./fixtures/contract/', import.meta.url));
const EXPECTED = join(ROOT, 'expected');

const IN_CI = (process.env['CI'] ?? '') !== '' && process.env['CI'] !== 'false';
const WANTS_UPDATE = process.env['ARABFY_UPDATE_CONTRACT'] === '1';
/** Rewriting happens only when asked for, and never in CI. */
const UPDATE = WANTS_UPDATE && !IN_CI;

interface Case {
  readonly name: string;
  readonly template: string;
  readonly path: string;
  readonly handle?: string;
  readonly query?: Readonly<Record<string, string>>;
}

const CASES: Readonly<Record<string, readonly Case[]>> = {
  basics: [
    { name: 'index', template: 'index', path: '/' },
    { name: 'product-sized-sale', template: 'product', path: '/products/white-jasmine', handle: 'white-jasmine' },
    { name: 'product-single', template: 'product', path: '/products/royal-bakhoor', handle: 'royal-bakhoor' },
    { name: 'product-sold-out', template: 'product', path: '/products/saffron-vanilla', handle: 'saffron-vanilla' },
    { name: 'collection-oud', template: 'collection', path: '/collections/oud', handle: 'oud' },
    { name: 'collection-all', template: 'collection', path: '/collections/all', handle: 'all' },
    { name: 'page-about', template: 'page', path: '/pages/about', handle: 'about' },
    { name: 'cart', template: 'cart', path: '/cart' },
    { name: 'search', template: 'search', path: '/search', query: { q: 'oud' } },
    { name: 'not-found', template: '404', path: '/nowhere' },
  ],
  structure: [
    { name: 'index', template: 'index', path: '/' },
    { name: 'product', template: 'product', path: '/products/amber-gold', handle: 'amber-gold' },
    { name: 'collection', template: 'collection', path: '/collections/perfumes', handle: 'perfumes' },
    { name: 'page', template: 'page', path: '/pages/shipping', handle: 'shipping' },
    { name: 'cart', template: 'cart', path: '/cart' },
    { name: 'search', template: 'search', path: '/search', query: { q: 'amber' } },
    { name: 'not-found', template: '404', path: '/nowhere' },
  ],
  commerce: [
    { name: 'index-branches', template: 'index', path: '/' },
    { name: 'index-branches-page-2', template: 'index', path: '/', query: { page: '2' } },
    { name: 'collection-page-1', template: 'collection', path: '/collections/perfumes', handle: 'perfumes' },
    { name: 'collection-page-3', template: 'collection', path: '/collections/perfumes', handle: 'perfumes', query: { page: '3' } },
    { name: 'collection-beyond-last-page', template: 'collection', path: '/collections/oud', handle: 'oud', query: { page: '9' } },
    { name: 'list-collections', template: 'list-collections', path: '/collections' },
    { name: 'list-collections-page-2', template: 'list-collections', path: '/collections', query: { page: '2' } },
    { name: 'product-variants', template: 'product', path: '/products/white-jasmine', handle: 'white-jasmine' },
    { name: 'product-single', template: 'product', path: '/products/royal-bakhoor', handle: 'royal-bakhoor' },
    { name: 'cart', template: 'cart', path: '/cart' },
    { name: 'page-contact-form', template: 'page', path: '/pages/about', handle: 'about' },
    { name: 'search-paginated', template: 'search', path: '/search', query: { q: 'oud', page: '1' } },
    { name: 'not-found', template: '404', path: '/nowhere' },
  ],
};

async function walk(dir: string, into: Map<string, string>, base: string): Promise<void> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) await walk(path, into, base);
    else into.set(relative(base, path).split(sep).join('/'), await readFile(path, 'utf8'));
  }
}

async function loadTheme(name: string): Promise<ThemeSource> {
  const files = new Map<string, string>();
  await walk(join(ROOT, name), files, join(ROOT, name));
  return Object.fromEntries(files);
}

/** The lines that differ, a few at a time, numbered, so a failure reads as a diff. */
function describeDifference(actual: string, expected: string): string {
  const a = actual.split('\n');
  const e = expected.split('\n');
  const out: string[] = [];
  for (let i = 0; i < Math.max(a.length, e.length) && out.length < 40; i += 1) {
    if (a[i] === e[i]) continue;
    out.push(`line ${i + 1}:`, `  - committed: ${e[i] ?? '(no line)'}`, `  + rendered:  ${a[i] ?? '(no line)'}`);
  }
  const more = a.length === e.length && out.length < 40 ? '' : `\n(${a.length} lines rendered, ${e.length} committed)`;
  return out.join('\n') + more;
}

let pool: RenderPool;
const themes = new Map<string, ThemeSource>();

beforeAll(async () => {
  for (const name of Object.keys(CASES)) themes.set(name, await loadTheme(name));
  pool = createRenderPool({ size: 2 });
  await pool.ready();
});

afterAll(async () => {
  await pool.close();
});

describe('the reference themes', () => {
  it('cannot be rewritten by accident in CI', () => {
    expect(WANTS_UPDATE && IN_CI, 'ARABFY_UPDATE_CONTRACT=1 is set in CI: expected outputs are rewritten on a developer machine, then committed').toBe(false);
  });

  it('are three, each a whole theme', () => {
    expect(Object.keys(CASES).toSorted()).toEqual(['basics', 'commerce', 'structure']);
    for (const name of Object.keys(CASES)) {
      const files = themes.get(name) ?? {};
      for (const required of ['layout/theme.liquid', 'config/settings_schema.json', 'config/settings_data.json', 'locales/ar.json', 'locales/en.json', 'templates/404.json']) {
        expect(files, `${name} lacks ${required}`).toHaveProperty([required]);
      }
    }
  });

  it('fail on a change of one word, and say which line', async () => {
    const files = { ...themes.get('basics') };
    files['layout/theme.liquid'] = (files['layout/theme.liquid'] ?? '').replace('<main>', '<main class="changed">');
    const result = await pool.render(
      renderRequest(files, { themeVersionId: 'contract-basics-changed', template: '404', locale: 'en', path: '/nowhere', data: { kind: 'sample' }, head: '<title>contract</title>' }),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.failure));
    const committed = await readFile(join(EXPECTED, 'basics', 'not-found.en.html'), 'utf8').catch(() => result.html);
    if (UPDATE) return;
    expect(result.html).not.toBe(committed);
    const diff = describeDifference(result.html, committed);
    expect(diff).toContain('- committed: <main>');
    expect(diff).toContain('+ rendered:  <main class="changed">');
  });

  it('commit an expected output for every case, and nothing else', async () => {
    if (UPDATE) return;
    const want = Object.entries(CASES).flatMap(([theme, cases]) => cases.flatMap((c) => LOCALES.map((l) => `${theme}/${c.name}.${l}.html`))).toSorted();
    const have = new Map<string, string>();
    await mkdir(EXPECTED, { recursive: true });
    await walk(EXPECTED, have, EXPECTED);
    expect([...have.keys()].toSorted()).toEqual(want);
  });

  for (const [theme, cases] of Object.entries(CASES)) {
    describe(theme, () => {
      for (const c of cases) {
        for (const locale of LOCALES satisfies readonly Locale[]) {
          it(`${c.name} in ${locale}`, async () => {
            const files = themes.get(theme) ?? {};
            const result = await pool.render(
              renderRequest(files, {
                themeVersionId: `contract-${theme}`,
                template: c.template,
                locale,
                path: c.path,
                query: c.query ?? {},
                handle: c.handle,
                data: { kind: 'sample' },
                head: '<title>contract</title>',
              }),
            );
            if (!result.ok) throw new Error(`${theme}/${c.name}.${locale} failed to render: ${JSON.stringify(result.failure)}`);
            expect(result.queries).toBeLessThanOrEqual(40);

            const file = join(EXPECTED, theme, `${c.name}.${locale}.html`);
            if (UPDATE) {
              await mkdir(dirname(file), { recursive: true });
              await writeFile(file, result.html, 'utf8');
              return;
            }
            let committed: string;
            try {
              committed = await readFile(file, 'utf8');
            } catch {
              throw new Error(`no committed output at ${relative(ROOT, file)}; write it on purpose with ARABFY_UPDATE_CONTRACT=1 (see the top of this file)`);
            }
            if (result.html !== committed) {
              throw new Error(
                `${theme}/${c.name}.${locale} no longer renders as committed (${relative(ROOT, file)}).\n${describeDifference(result.html, committed)}\n` +
                  'If the change is intended, regenerate with ARABFY_UPDATE_CONTRACT=1 and commit the diff.',
              );
            }
          });
        }
      }
    });
  }
});
