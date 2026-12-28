// A new migration does not copy a function whole to change it: that is how a rule gets lost. The exceptions are
// written down, each with a reason and a test.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALLOWLIST, definedFunctions, run } from '../../tools/gates/function-redefinition.gate.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'arabfy-fn-'));
  await mkdir(join(root, 'db', 'migrations'), { recursive: true });
  await mkdir(join(root, 'tools', 'gates'), { recursive: true });
  await mkdir(join(root, 'test'), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const migration = (name: string, sql: string): Promise<void> => writeFile(join(root, 'db', 'migrations', name), sql);
const allow = (entries: unknown): Promise<void> => writeFile(join(root, ALLOWLIST), JSON.stringify(entries));
const define = 'CREATE FUNCTION guard() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;';
const replace = 'CREATE OR REPLACE FUNCTION public."guard"() RETURNS int LANGUAGE sql AS $$ SELECT 2 $$;';
const entry = { function: 'guard', reason: 'the signature cannot change', test: 'test/guard.test.ts' };

describe('function-redefinition gate', () => {
  it('passes the shipped migrations', async () => {
    expect(await run()).toEqual([]);
  });

  it('reads names with a schema, quotes and digits, and not those in comments', () => {
    expect(definedFunctions(`${replace}\ncreate function m27a_x () ...\n-- CREATE FUNCTION no()\n/* CREATE FUNCTION nor() */`)).toEqual(['guard', 'm27a_x']);
  });

  it('refuses a new file that redefines a function of an earlier one, by replacing or creating it again', async () => {
    await migration('0001_a.sql', define);
    await migration('0232_b.sql', replace);
    await migration('0233_c.sql', `DROP FUNCTION guard(); ${define}`);
    const problems = await run(root);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('0232_b.sql: redefines guard() of 0001_a.sql');
  });

  it('lets a new function through, and leaves history alone', async () => {
    await migration('0001_a.sql', define);
    await migration('0231_b.sql', replace);
    await migration('0232_c.sql', 'CREATE FUNCTION other() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;');
    expect(await run(root)).toEqual([]);
  });

  it('accepts a listed function that gives a reason and a test', async () => {
    await migration('0001_a.sql', define);
    await migration('0232_b.sql', replace);
    await writeFile(join(root, 'test', 'guard.test.ts'), '');
    await allow([entry]);
    expect(await run(root)).toEqual([]);
  });

  it('refuses an entry with no reason, with a test that is not there, or that nothing needs', async () => {
    await migration('0001_a.sql', define);
    await migration('0232_b.sql', replace);
    await allow([{ ...entry, reason: ' ' }]);
    expect(await run(root)).toHaveLength(1);
    await allow([entry]);
    expect((await run(root))[0]).toContain('does not exist');
    await writeFile(join(root, 'test', 'guard.test.ts'), '');
    await allow([entry, { ...entry, function: 'gone' }]);
    expect((await run(root))[0]).toContain('gone is redefined by no checked migration');
  });
});
