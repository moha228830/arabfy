// Spec 13.1: the merchant page is nobel's, copied and not rewritten. `apps/web`
// holds exactly the files of nobel's `web/` at the commit named in UPSTREAM, each
// byte for byte, except those CHANGES.md lists with a reason. UPSTREAM's first
// line is the commit; the rest are `sha256  path` of every file of nobel's
// `web/` at it, so the check needs no checkout of nobel. When a checkout is at
// hand (NOBEL_REPO, mounted read-only), the manifest itself is checked against
// git.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../apps/web/', import.meta.url);
const WEB = fileURLToPath(ROOT);
const BOOKKEEPING = new Set(['UPSTREAM', 'CHANGES.md']);

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => (entry.isDirectory() ? filesIn(join(dir, entry.name)) : [join(dir, entry.name)]))
    .toSorted();
}

const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

const lines = readFileSync(new URL('UPSTREAM', ROOT), 'utf8').split('\n').filter((line) => line !== '');
const COMMIT = lines[0] ?? '';
const MANIFEST = new Map(
  lines.slice(1).map((line): [string, string] => {
    const match = /^([0-9a-f]{64}) {2}(\S.*)$/u.exec(line);
    if (match === null) throw new Error(`UPSTREAM line is not «sha256  path»: ${line}`);
    return [match[2] ?? '', match[1] ?? ''];
  }),
);

/** The files CHANGES.md says were changed: a bullet whose first word is the path in backticks. */
function changedFiles(): Map<string, string> {
  const text = existsSync(new URL('CHANGES.md', ROOT)) ? readFileSync(new URL('CHANGES.md', ROOT), 'utf8') : '';
  return new Map([...text.matchAll(/^- `([^`]+)`\s*(?:—|-)\s*(.+)$/gmu)].map((m): [string, string] => [m[1] ?? '', m[2] ?? '']));
}

const present = new Map(
  filesIn(WEB)
    .map((file): [string, string] => [relative(WEB, file).split(sep).join('/'), file])
    .filter(([path]) => !BOOKKEEPING.has(path)),
);

describe('apps/web against nobel’s web/', () => {
  it('names a commit', () => {
    expect(COMMIT).toMatch(/^[0-9a-f]{40}$/u);
  });

  it('has every file of nobel’s web/ and no other', () => {
    expect([...present.keys()]).toEqual([...MANIFEST.keys()].toSorted());
  });

  it('has each file byte for byte, except those CHANGES.md lists', () => {
    const changed = changedFiles();
    const different = [...present].filter(([path, file]) => sha(readFileSync(file)) !== MANIFEST.get(path)).map(([path]) => path);
    const unexplained = different.filter((path) => !changed.has(path));
    expect(unexplained, 'changed from nobel but not in CHANGES.md').toEqual([]);
  });

  it('lists in CHANGES.md only files that really differ, each with a reason', () => {
    for (const [path, reason] of changedFiles()) {
      const file = present.get(path);
      expect(file, `${path} is in CHANGES.md but not in apps/web`).toBeDefined();
      expect(sha(readFileSync(file ?? '')), `${path} is listed in CHANGES.md but is identical to nobel's`).not.toBe(MANIFEST.get(path));
      expect(reason.trim().length, `${path} needs a reason`).toBeGreaterThan(10);
    }
  });
});

describe('the manifest against nobel’s git', () => {
  const repo = process.env['NOBEL_REPO'] ?? '/nobel';
  const git = (args: string[]): Buffer => execFileSync('git', ['-c', 'safe.directory=*', '-C', repo, ...args], { maxBuffer: 256 * 1024 * 1024 });
  const available = existsSync(join(repo, '.git')) || existsSync(join(repo, 'HEAD'));

  it.skipIf(!available)('is what nobel’s web/ was at UPSTREAM’s commit', () => {
    const names = git(['ls-tree', '-r', '--name-only', COMMIT, '--', 'web'])
      .toString('utf8')
      .split('\n')
      .filter((name) => name !== '')
      .map((name) => name.replace(/^web\//u, ''));
    expect(names.toSorted()).toEqual([...MANIFEST.keys()].toSorted());
    for (const name of names) {
      expect(sha(git(['show', `${COMMIT}:web/${name}`])), name).toBe(MANIFEST.get(name));
    }
  });
});
