import { afterEach, describe, expect, it } from 'vitest';
import { check } from '../../tools/gates/layers.gate.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const clean = {
  'src/kernel/money.ts': 'export const money = 1;\n',
  'src/kernel/index.ts': "export { money } from './money.ts';\n",
  'src/modules/orders/index.ts': "export { placeOrder } from './application/place-order.ts';\n",
  'src/modules/orders/domain/order.ts': "import { money } from '../../../kernel/money.ts';\nexport const order = money;\n",
  'src/modules/orders/application/place-order.ts':
    "import { order } from '../domain/order.ts';\nimport { stock } from '../../catalog/index.ts';\nexport const placeOrder = [order, stock];\n",
  'src/modules/orders/infra/pg-orders.ts':
    "import { placeOrder } from '../application/place-order.ts';\nimport { order } from '../domain/order.ts';\nexport const pg = [placeOrder, order];\n",
  'src/modules/orders/http/routes.ts': "import { placeOrder } from '../application/place-order.ts';\nexport const routes = placeOrder;\n",
  'src/modules/catalog/index.ts': "export const stock = 1;\n",
  'src/main.ts': "import { placeOrder } from './modules/orders/index.ts';\nimport { pg } from './modules/orders/infra/pg-orders.ts';\nexport const app = [placeOrder, pg];\n",
};

async function problemsFor(files: Record<string, string>): Promise<string[]> {
  return check(await makeTree(files));
}

describe('layers gate', () => {
  it('passes on a tree without src/', async () => {
    expect(await problemsFor({ 'README.md': 'x\n' })).toEqual([]);
  });

  it('passes on a kernel-only tree', async () => {
    expect(await problemsFor({ 'src/kernel/a.ts': 'export const a = 1;\n' })).toEqual([]);
  });

  it('passes on a clean modular tree except main reaching into infra', async () => {
    const problems = await problemsFor(clean);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('src/main.ts');
  });

  it('passes when main only imports module index files', async () => {
    const files = { ...clean, 'src/main.ts': "import { placeOrder } from './modules/orders/index.ts';\nexport const app = placeOrder;\n" };
    expect(await problemsFor(files)).toEqual([]);
  });

  it('flags kernel importing a module', async () => {
    const problems = await problemsFor({
      ...clean,
      'src/main.ts': 'export const app = 1;\n',
      'src/kernel/bad.ts': "import { stock } from '../modules/catalog/index.ts';\nexport const bad = stock;\n",
    });
    expect(problems).toEqual([expect.stringContaining('src/kernel/bad.ts:1')]);
    expect(problems[0]).toContain('kernel');
  });

  it.each([
    ['domain imports application', 'src/modules/orders/domain/bad.ts', "import { placeOrder } from '../application/place-order.ts';"],
    ['domain imports infra', 'src/modules/orders/domain/bad.ts', "import { pg } from '../infra/pg-orders.ts';"],
    ['application imports infra', 'src/modules/orders/application/bad.ts', "import { pg } from '../infra/pg-orders.ts';"],
    ['application imports http', 'src/modules/orders/application/bad.ts', "import { routes } from '../http/routes.ts';"],
    ['infra imports http', 'src/modules/orders/infra/bad.ts', "import { routes } from '../http/routes.ts';"],
    ['http imports domain', 'src/modules/orders/http/bad.ts', "import { order } from '../domain/order.ts';"],
    ['http imports infra', 'src/modules/orders/http/bad.ts', "import { pg } from '../infra/pg-orders.ts';"],
    ['layer imports its own index', 'src/modules/orders/application/bad.ts', "import { placeOrder } from '../index.ts';"],
  ])('flags: %s', async (_name, file, line) => {
    const problems = await problemsFor({
      ...clean,
      'src/main.ts': 'export const app = 1;\n',
      [file]: `${line}\nexport const bad = 1;\n`,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(`${file}:1`);
  });

  it.each([
    ['static deep import', "import { s } from '../../catalog/domain/stock.ts';"],
    ['re-export deep import', "export { s } from '../../catalog/domain/stock.ts';"],
    ['dynamic deep import', "const s = await import('../../catalog/domain/stock.ts');"],
  ])('flags cross-module %s', async (_name, line) => {
    const problems = await problemsFor({
      ...clean,
      'src/main.ts': 'export const app = 1;\n',
      'src/modules/catalog/domain/stock.ts': 'export const s = 1;\n',
      'src/modules/orders/application/bad.ts': `${line}\nexport const bad = 1;\n`,
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('src/modules/orders/application/bad.ts:1');
    expect(problems[0]).toContain('catalog');
  });

  it('flags a module file outside any layer and an unknown layer', async () => {
    const problems = await problemsFor({
      ...clean,
      'src/main.ts': 'export const app = 1;\n',
      'src/modules/orders/helper.ts': 'export const h = 1;\n',
      'src/modules/orders/utils/x.ts': 'export const x = 1;\n',
    });
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toContain('src/modules/orders/helper.ts');
    expect(problems.join('\n')).toContain('src/modules/orders/utils/x.ts');
  });

  it('flags an import cycle, also outside modules', async () => {
    const problems = await problemsFor({
      'src/kernel/a.ts': "import { b } from './b.ts';\nexport const a = b;\n",
      'src/kernel/b.ts': "import { a } from './a.ts';\nexport const b = a;\n",
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('cycle');
    expect(problems[0]).toContain('src/kernel/a.ts');
    expect(problems[0]).toContain('src/kernel/b.ts');
  });

  it('flags a self import as a cycle', async () => {
    const problems = await problemsFor({ 'src/kernel/a.ts': "import { a } from './a.ts';\nexport { a };\n" });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('cycle');
  });
});
