import { afterEach, describe, expect, it } from 'vitest';
import { check } from '../../tools/gates/size.gate.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const lines = (n: number): string => 'const a = 1;\n'.repeat(n);

describe('size gate', () => {
  it('passes when every file is within 400 lines', async () => {
    const root = await makeTree({ 'src/a.ts': lines(400), 'tools/b.ts': lines(10) });
    expect(await check(root)).toEqual([]);
  });

  it('flags a file over 400 lines in src and in tools', async () => {
    const root = await makeTree({ 'src/a.ts': lines(401), 'tools/b.ts': lines(500), 'test/c.ts': lines(900) });
    const problems = await check(root);
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toContain('src/a.ts');
    expect(problems.join('\n')).toContain('tools/b.ts');
  });

  it('ignores node_modules', async () => {
    const root = await makeTree({ 'tools/node_modules/x/y.ts': lines(900) });
    expect(await check(root)).toEqual([]);
  });

  it('lets an allow-listed file exceed the limit', async () => {
    const root = await makeTree({
      'src/big.ts': lines(900),
      'tools/gates/size-allowlist.json': JSON.stringify([{ path: 'src/big.ts', reason: 'moved page, recorded exception' }]),
    });
    expect(await check(root)).toEqual([]);
  });

  it('rejects an allow-list entry with no reason or a missing file', async () => {
    const root = await makeTree({
      'src/a.ts': lines(5),
      'tools/gates/size-allowlist.json': JSON.stringify([{ path: 'src/a.ts' }, { path: 'src/gone.ts', reason: 'x' }]),
    });
    const problems = await check(root);
    expect(problems).toHaveLength(2);
  });
});
