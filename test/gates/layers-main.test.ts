// main.ts is the composition root (spec 5): it builds every module's
// infrastructure and wires it to the use cases and the routes, so it may import
// any layer of any module. Nothing else gains that right, and nothing imports main.ts.
import { afterEach, describe, expect, it } from 'vitest';
import { check } from '../../tools/gates/layers.gate.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const modules = {
  'src/kernel/money.ts': 'export const money = 1;\n',
  'src/modules/orders/index.ts': "export { placeOrder } from './application/place-order.ts';\n",
  'src/modules/orders/domain/order.ts': 'export const order = 1;\n',
  'src/modules/orders/application/place-order.ts': "import { order } from '../domain/order.ts';\nexport const placeOrder = order;\n",
  'src/modules/orders/infra/pg-orders.ts': "import { placeOrder } from '../application/place-order.ts';\nexport const pg = placeOrder;\n",
  'src/modules/orders/http/routes.ts': "import { placeOrder } from '../application/place-order.ts';\nexport const routes = placeOrder;\n",
};

describe('layers gate and the composition root', () => {
  it.each([
    ['infra', "import { pg } from './modules/orders/infra/pg-orders.ts';"],
    ['http', "import { routes } from './modules/orders/http/routes.ts';"],
    ['application', "import { placeOrder } from './modules/orders/application/place-order.ts';"],
    ['domain', "import { order } from './modules/orders/domain/order.ts';"],
    ['index', "import { placeOrder } from './modules/orders/index.ts';"],
    ['kernel', "import { money } from './kernel/money.ts';"],
  ])('lets main.ts import the %s layer of a module', async (_layer, line) => {
    const root = await makeTree({ ...modules, 'src/main.ts': `${line}\nexport const app = 1;\n` });
    expect(await check(root)).toEqual([]);
  });

  it('lets main.ts import all of them together', async () => {
    const root = await makeTree({
      ...modules,
      'src/main.ts':
        "import { pg } from './modules/orders/infra/pg-orders.ts';\nimport { routes } from './modules/orders/http/routes.ts';\nexport const app = [pg, routes];\n",
    });
    expect(await check(root)).toEqual([]);
  });

  it('does not give the right to another file outside the modules', async () => {
    const root = await makeTree({
      ...modules,
      'src/main.ts': 'export const app = 1;\n',
      'src/config.ts': "import { pg } from './modules/orders/infra/pg-orders.ts';\nexport const config = pg;\n",
    });
    expect(await check(root)).toEqual([expect.stringContaining('src/config.ts:1')]);
  });

  it('does not let a module reach into another module through main.ts, or anything import main.ts', async () => {
    const root = await makeTree({
      ...modules,
      'src/main.ts': 'export const app = 1;\n',
      'src/modules/orders/http/bad.ts': "import { app } from '../../../main.ts';\nexport const bad = app;\n",
    });
    expect(await check(root)).toEqual([expect.stringContaining('nothing imports main.ts')]);
  });

  it('still refuses main.ts an import cycle', async () => {
    const root = await makeTree({
      ...modules,
      'src/main.ts': "import { x } from './modules/orders/infra/cycle.ts';\nexport const app = x;\n",
      'src/modules/orders/infra/cycle.ts': "import { app } from '../../../main.ts';\nexport const x = app;\n",
    });
    const problems = await check(root);
    expect(problems.some((p) => p.includes('import cycle') || p.includes('nothing imports main.ts'))).toBe(true);
  });
});
