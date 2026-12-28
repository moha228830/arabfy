import { afterEach, describe, expect, it } from 'vitest';
import { check } from '../../tools/gates/table-ownership.gate.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const owners = { 'tools/gates/table-owners.json': JSON.stringify({ orders: 'orders', coupons: 'checkout', audit_log: 'kernel' }) };
const sql = (statement: string): string => `import { sql } from 'kysely';\nexport const run = (tx: never) => sql\`\n  ${statement}\`.execute(tx);\n`;

async function problemsFor(files: Record<string, string>): Promise<string[]> {
  return check(await makeTree({ ...owners, ...files }));
}

const mine = 'src/modules/orders/infra/a.ts';
const theirs = 'src/modules/offers/infra/b.ts';

describe('table ownership gate', () => {
  it('passes on a tree without src/', async () => {
    expect(await problemsFor({ 'README.md': 'x\n' })).toEqual([]);
  });

  it('passes when each module writes its own tables, and reads or locks another', async () => {
    expect(
      await problemsFor({
        [mine]: sql('UPDATE orders SET a = 1'),
        [theirs]: `// UPDATE orders is the owner's\n${sql('SELECT * FROM orders o FOR UPDATE OF o')}`,
        'src/modules/checkout/infra/c.ts': sql('INSERT INTO coupons (id) VALUES (1) ON CONFLICT (id) DO UPDATE SET id = 1'),
        'src/modules/checkout/application/d.ts': "export const hint = 'you cannot update this';\n",
      }),
    ).toEqual([]);
  });

  it.each([
    'INSERT INTO coupons (id) VALUES (1) ON CONFLICT DO NOTHING',
    'UPDATE coupons SET active = false',
    'DELETE FROM coupons WHERE id = 1',
    'insert into coupons (id) values (1)',
  ])('flags a foreign write: %s', async (statement) => {
    const problems = await problemsFor({ [theirs]: sql(statement) });
    expect(problems).toEqual([expect.stringContaining(`${theirs}:3: module offers writes coupons, which module checkout owns`)]);
  });

  it.each(['insertInto', 'updateTable', 'deleteFrom'])("flags the query builder's %s on a foreign table", async (call) => {
    const problems = await problemsFor({ [theirs]: `export const run = (db: never) => db.${call}('coupons as c');\n` });
    expect(problems).toEqual([expect.stringContaining('module offers writes coupons')]);
  });

  it('flags a module writing a kernel table', async () => {
    expect(await problemsFor({ [mine]: sql('INSERT INTO audit_log (id) VALUES (1)') })).toEqual([expect.stringContaining('which the kernel owns')]);
  });

  it('flags a table without an owner and a table named at run time', async () => {
    const problems = await problemsFor({ [mine]: sql('DELETE FROM mystery'), [theirs]: sql('UPDATE ${sql.table(name)} SET a = 1') });
    expect(problems).toEqual([expect.stringContaining('named at run time'), expect.stringContaining('mystery, which has no owner')]);
  });

  it('accepts a listed exception with its reason, and refuses one that no longer applies', async () => {
    const allow = JSON.stringify([{ file: theirs, table: 'coupons', reason: 'moves next' }]);
    const files = { 'tools/gates/table-ownership-allow.json': allow };
    expect(await problemsFor({ ...files, [theirs]: sql('DELETE FROM coupons') })).toEqual([]);
    expect(await problemsFor({ ...files, [theirs]: sql('SELECT 1') })).toEqual([expect.stringContaining('remove the entry')]);
  });
});
