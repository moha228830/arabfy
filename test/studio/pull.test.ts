// BLD-8: what a pull keeps from a workshop. A file outside the contract paths,
// a symlink, a `..` path, an oversized file and a case collision never enter
// the theme; good files do. Real workshops, plus a fake one for the paths and
// sizes a real container cannot be made to produce.
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { pullTheme } from '../../src/modules/studio/application/pull/pull-theme.ts';
import type { PullPolicy, PulledTheme } from '../../src/modules/studio/application/pull/pull-theme.ts';
import type { Workshop, WorkshopEntry } from '../../src/modules/studio/domain/workshop.ts';
import { LIMITS, REQUIRED_TEMPLATES, THEME_FOLDERS } from '../../src/modules/themes/domain/contract.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { sh, testProvider } from './workshop-helpers.ts';

const policy: PullPolicy = { folders: THEME_FOLDERS, limits: LIMITS, requiredTemplates: REQUIRED_TEMPLATES };
// Real containers: slower than the default when the machine is busy.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

const t = testProvider('pull');

afterEach(async () => {
  await t.killAll();
});
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

afterAll(async () => {
  await t.provider.sweep();
});

const reasons = (theme: PulledTheme): Record<string, string> => Object.fromEntries(theme.ignored.map((i) => [i.path, i.reason]));

describe('a real workshop', () => {
  it('keeps good files and ignores everything the contract does not allow', async () => {
    const ws = await t.create();
    const root = '/work/theme';
    const put = (path: string, content: string | Uint8Array): Promise<void> => ws.writeFile(`${root}/${path}`, content);
    await put('layout/theme.liquid', '<html>{{ content_for_layout }}</html>');
    await put('templates/index.json', '{"sections":{}}');
    await put('templates/page.about.json', '{"sections":{}}');
    await put('locales/ar.json', '{"hello":"مرحبا"}');
    await put('assets/app.css', 'body{margin:0}');
    await put('assets/logo.png', PNG);
    // Not allowed:
    await put('notes.txt', 'outside any theme folder');
    await put('node_modules/x/index.js', 'module.exports = 1');
    await put('layout/evil.php', '<?php');
    await put('assets/icon.svg', '<svg></svg>');
    await put('assets/UPPER.CSS', 'a{}');
    await put('assets/huge.css', 'a'.repeat(LIMITS.textFileBytes + 1));
    await put('assets/big.png', new Uint8Array(LIMITS.imageFileBytes + 1));
    await put('assets/bad.js', Uint8Array.from([0xff, 0xfe, 0x41]));
    await put('snippets/Card.liquid', 'one');
    await put('snippets/card.liquid', 'two');
    await put('snippets/é.liquid', 'composed');
    await put('snippets/é.liquid', 'decomposed');
    await sh(ws, `ln -s /etc/passwd ${root}/assets/link.css && ln -s /etc ${root}/templates/dir && ln -s /etc ${root}/config && mkfifo ${root}/assets/pipe.css`);

    const theme = await pullTheme(ws, root, policy);

    expect(Object.keys(theme.files).toSorted()).toEqual(['layout/theme.liquid', 'locales/ar.json', 'templates/index.json', 'templates/page.about.json', 'assets/app.css'].toSorted());
    expect(theme.files['locales/ar.json']).toBe('{"hello":"مرحبا"}');
    expect(theme.binaries).toEqual({ 'assets/logo.png': { bytes: PNG.byteLength, sniff: 'png' } });
    expect(theme.binaryContents['assets/logo.png']).toEqual(PNG);
    expect(theme.extraTemplates).toEqual(['page.about']);
    expect(theme.symlinks).toEqual(['assets/link.css', 'config', 'templates/dir']);

    expect(reasons(theme)).toEqual({
      'notes.txt': 'outside_contract',
      'node_modules/x/index.js': 'outside_contract',
      'layout/evil.php': 'extension',
      'assets/icon.svg': 'extension',
      'assets/UPPER.CSS': 'extension',
      'assets/huge.css': 'too_large',
      'assets/big.png': 'too_large',
      'assets/bad.js': 'invalid_utf8',
      'snippets/Card.liquid': 'case_collision',
      'snippets/card.liquid': 'case_collision',
      'snippets/é.liquid': 'case_collision',
      'snippets/é.liquid': 'case_collision',
      'assets/link.css': 'symlink',
      'templates/dir': 'symlink',
      config: 'symlink',
      'assets/pipe.css': 'special_file',
    });
    for (const bad of ['notes.txt', 'assets/link.css', 'snippets/card.liquid', 'assets/huge.css']) {
      expect(theme.files).not.toHaveProperty(bad);
      expect(theme.binaries).not.toHaveProperty(bad);
    }
    // Nothing from beyond a link came in.
    expect(Object.keys(theme.files).some((p) => p.startsWith('templates/dir/') || p.startsWith('config/'))).toBe(false);
    // The result is what the gate takes.
    const input: GateInput = theme;
    expect(input.files).toBe(theme.files);
    await ws.kill();
  });

  it('reads a text file as UTF-8 exactly and keeps a byte-order mark', async () => {
    const ws = await t.create();
    await ws.writeFile('/work/theme/locales/en.json', '﻿{"a":"é"}');
    const theme = await pullTheme(ws, '/work/theme', policy);
    expect(theme.files['locales/en.json']).toBe('﻿{"a":"é"}');
    await ws.kill();
  });

  it('fails the pull when the root is missing or holds too many entries', async () => {
    const ws = await t.create();
    await expect(pullTheme(ws, '/work/none', policy)).rejects.toThrow();
    await sh(ws, 'mkdir -p /work/many/assets && cd /work/many/assets && for i in 1 2 3 4 5 6; do : > f$i.css; done');
    await expect(pullTheme(ws, '/work/many', { ...policy, maxEntries: 4 })).rejects.toThrow(/more than 4 entries/u);
    await ws.kill();
  });

  it('caps the number of files and the total size, counted as files are read', async () => {
    const ws = await t.create();
    for (const name of ['a', 'b', 'c', 'd']) await ws.writeFile(`/work/theme/snippets/${name}.liquid`, 'x'.repeat(400));
    const counted = await pullTheme(ws, '/work/theme', { ...policy, limits: { ...LIMITS, fileCount: 3 } });
    expect(Object.keys(counted.files)).toEqual(['snippets/a.liquid', 'snippets/b.liquid', 'snippets/c.liquid']);
    expect(reasons(counted)).toEqual({ 'snippets/d.liquid': 'too_many_files' });
    const sized = await pullTheme(ws, '/work/theme', { ...policy, limits: { ...LIMITS, themeBytes: 1000 } });
    expect(Object.keys(sized.files)).toEqual(['snippets/a.liquid', 'snippets/b.liquid']);
    expect(reasons(sized)).toEqual({ 'snippets/c.liquid': 'total_size', 'snippets/d.liquid': 'total_size' });
    await ws.kill();
  });
});

const never = (): never => {
  throw new Error('not used');
};

/** A workshop that says what the test tells it to, including what a real one never would. */
function fake(entries: readonly WorkshopEntry[], read: (path: string, maxBytes: number) => Uint8Array): Workshop {
  return {
    id: 'fake',
    platformAddress: 'http://127.0.0.1',
    exec: never,
    writeFile: never,
    urlFor: never,
    kill: never,
    walk: () => Promise.resolve(entries),
    readFile: (path, maxBytes) => Promise.resolve(read(path, maxBytes)),
  };
}

describe('paths and sizes a real container cannot make', () => {
  it('ignores `..`, absolute, backslash and empty-segment paths', async () => {
    const bad = ['../etc/passwd', 'layout/../../etc/passwd', '/etc/passwd', 'layout\\theme.liquid', 'layout//theme.liquid', 'layout/./theme.liquid', 'assets/a\u0000.css', ''];
    const entries: WorkshopEntry[] = [...bad, 'layout/theme.liquid'].map((path) => ({ path, kind: 'file', size: 1 }));
    const ws = fake(entries, () => Uint8Array.from([0x61]));
    const theme = await pullTheme(ws, '/work/theme', policy);
    expect(Object.keys(theme.files)).toEqual(['layout/theme.liquid']);
    expect(theme.ignored.map((i) => i.reason)).toEqual(bad.map(() => 'bad_path'));
    expect(theme.ignored.map((i) => i.path)).toEqual(bad);
  });

  it('does not trust the size the walk reports: the limit applies to what is read', async () => {
    const seen: number[] = [];
    const ws = fake([{ path: 'assets/liar.css', kind: 'file', size: 1 }], (_path, maxBytes) => {
      seen.push(maxBytes);
      return new Uint8Array(maxBytes);
    });
    const theme = await pullTheme(ws, '/work/theme', policy);
    expect(theme.files).toEqual({});
    expect(reasons(theme)).toEqual({ 'assets/liar.css': 'too_large' });
    expect(seen).toEqual([LIMITS.textFileBytes + 1]);
  });

  it('ignores an unreadable file and carries on', async () => {
    const ws = fake(
      [{ path: 'assets/a.css', kind: 'file', size: 1 }, { path: 'assets/b.css', kind: 'file', size: 1 }],
      (path) => {
        if (path.endsWith('a.css')) throw new Error('gone');
        return Uint8Array.from([0x62]);
      },
    );
    const theme = await pullTheme(ws, '/work/theme', policy);
    expect(Object.keys(theme.files)).toEqual(['assets/b.css']);
    expect(reasons(theme)).toEqual({ 'assets/a.css': 'unreadable' });
  });

  it('sniffs what the bytes are, whatever the name says', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    const ws = fake(
      [{ path: 'assets/fake.png', kind: 'file', size: svg.byteLength }, { path: 'assets/font.woff2', kind: 'file', size: 4 }, { path: 'assets/p.jpg', kind: 'file', size: 4 }],
      (path) => (path.endsWith('fake.png') ? svg : path.endsWith('font.woff2') ? new TextEncoder().encode('wOF2') : Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])),
    );
    const theme = await pullTheme(ws, '/work/theme', policy);
    expect(Object.fromEntries(Object.entries(theme.binaries).map(([p, b]) => [p, b.sniff]))).toEqual({ 'assets/fake.png': 'svg', 'assets/font.woff2': 'woff2', 'assets/p.jpg': 'jpeg' });
  });
});
