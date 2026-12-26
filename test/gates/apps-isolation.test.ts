// APP-5 (spec 18.4): the gate that keeps an app away from the database, a module's inside, the keys' vault, the disk and the
// network, seen on small trees that break it and on the real apps of this repository.
import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { check, run } from '../../tools/gates/apps-isolation.gate.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const refused = async (file: string): Promise<string[]> => check(await makeTree({ 'src/apps/x/x.ts': file, 'src/kernel/db/index.ts': 'export const db = 1;\n', 'src/kernel/secrets/index.ts': 'export const s = 1;\n', 'src/modules/shop/index.ts': 'export const m = 1;\n', 'src/modules/shop/infra/sql.ts': 'export const q = 1;\n', 'src/modules/shop/application/use.ts': 'export const u = 1;\n', 'src/compose/payments.ts': 'export const c = 1;\n' }));

describe('the apps isolation gate', () => {
  it.each([
    ['the kernel database', "import { db } from '../../kernel/db/index.ts';\n"],
    ['pg', "import pg from 'pg';\n"],
    ['kysely', "import { sql } from 'kysely';\n"],
    ['a subpath of a database package', "import x from 'pg/lib/client';\n"],
    ['the keys’ vault', "import { s } from '../../kernel/secrets/index.ts';\n"],
    ['a module’s infra', "import { q } from '../../modules/shop/infra/sql.ts';\n"],
    ['a module’s application folder', "import { u } from '../../modules/shop/application/use.ts';\n"],
    ['the composition root', "import { c } from '../../compose/payments.ts';\n"],
    ['the disk', "import { readFileSync } from 'node:fs';\n"],
    ['the disk without the prefix', "import fs from 'fs/promises';\n"],
    ['a child process', "import { exec } from 'node:child_process';\n"],
    ['a raw socket', "import net from 'node:net';\n"],
    ['https itself', "import https from 'node:https';\n"],
    ['a file outside src', "import x from '../../../tools/x.ts';\n"],
  ])('refuses an app that imports %s', async (_name, source) => {
    const problems = await refused(source);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^src\/apps\/x\/x\.ts:1 imports /u);
  });

  it('passes an app that uses only a module’s index, the kernel’s other helpers and itself', async () => {
    expect(await refused("import type { Q } from '../../modules/shop/index.ts';\nimport { z } from 'zod';\nimport { createHmac } from 'node:crypto';\nexport const a = 1;\n")).toEqual([]);
  });

  it('passes the real apps of this repository', async () => {
    expect(await run()).toEqual([]);
  });

  it('CAR-15: the gate looks at the three carrier apps, which pass it', async () => {
    for (const app of ['bosta', 'aramex', 'oto']) expect(existsSync(`src/apps/${app}/${app}.ts`), app).toBe(true);
    expect(await run()).toEqual([]);
  });
});
