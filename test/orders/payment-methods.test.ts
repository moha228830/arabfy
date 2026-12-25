// ORD-30: the payment methods are defined once, and what else spells them (the order machine,
// the database's checks, the model of the machines, the code that reads them) agrees with
// that registry.
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAYMENT_METHOD_IDS, PAYMENT_METHOD_RULES, TRANSITIONS, methodsCollecting, methodsShown, paymentMethodRule } from '../../src/modules/orders/index.ts';
import { listFiles } from '../../tools/gates/lib/walk.ts';
import { closeRig, createOrdersRig, type OrdersRig } from './kit.ts';

const sorted = (list: readonly string[]): string[] => [...list].toSorted();
const quoted = (text: string): string[] => [...text.matchAll(/'([a-z_]+)'/gu)].map((m) => m[1] ?? '');

let rig: OrdersRig;
beforeAll(async () => {
  rig = await createOrdersRig();
});
afterAll(async () => {
  await closeRig(rig);
});

async function constraint(name: string): Promise<string> {
  const r = await rig.admin.query<{ def: string }>("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = $1 AND conrelid = 'orders'::regclass", [name]);
  return r.rows[0]?.def ?? '';
}

describe('ORD-30: the registry', () => {
  it('has a rule for every id, each with both names', () => {
    expect(PAYMENT_METHOD_RULES.map((r) => r.id)).toEqual([...PAYMENT_METHOD_IDS]);
    for (const rule of PAYMENT_METHOD_RULES) expect(rule.name.ar !== '' && rule.name.en !== '').toBe(true);
  });

  it('offers a method that needs instructions only once the merchant wrote them', () => {
    expect(methodsShown({ hasInstructions: false, hasGateway: false })).toEqual(['cod']);
    expect(methodsShown({ hasInstructions: true, hasGateway: false })).toEqual(['cod', 'manual']);
    expect(methodsShown({ hasInstructions: true, hasGateway: true })).toEqual([...PAYMENT_METHOD_IDS]);
  });

  it('charges the cash-on-delivery fee only to the method that carries it', () => {
    expect(PAYMENT_METHOD_RULES.filter((r) => r.carriesCodFee).map((r) => r.id)).toEqual(['cod']);
  });
});

describe('ORD-30: the machine follows the registry', () => {
  it('writes one collect row per method, collecting when its rule says', () => {
    const collect = TRANSITIONS.filter((t) => t.action === 'collect');
    expect(sorted(collect.map((t) => t.variant))).toEqual(sorted(PAYMENT_METHOD_IDS));
    for (const t of collect) {
      expect(t.methods).toEqual([t.variant]);
      const once = paymentMethodRule(t.methods[0] ?? 'cod').collect === 'once_delivered';
      expect(t.fromFulfilment.includes('unfulfilled')).toBe(!once);
    }
  });
});

describe('ORD-30: the database holds the same methods', () => {
  it('orders_method_check allows exactly the registry', async () => {
    expect(sorted(quoted(await constraint('orders_method_check')))).toEqual(sorted(PAYMENT_METHOD_IDS));
  });

  it('orders_inv_cod_check names exactly the methods that are collected once delivered', async () => {
    const named = [...(await constraint('orders_inv_cod_check')).matchAll(/payment_method <> '([a-z_]+)'/gu)].map((m) => m[1] ?? '');
    expect(sorted(named)).toEqual(sorted(methodsCollecting('once_delivered')));
  });
});

describe('ORD-30: the model of the machines holds the same methods', () => {
  it('walks every registry method, and lets the "any time" ones collect before delivery', async () => {
    const text = await readFile(fileURLToPath(new URL('../../docs/spec/order-model.py', import.meta.url)), 'utf8');
    const walked = /for m in\s*\(([^)]*)\)/u.exec(text)?.[1] ?? '';
    expect(sorted(quoted(walked))).toEqual(sorted(PAYMENT_METHOD_IDS));
    const early = [...text.matchAll(/m in\s*\(([^)]*)\)\s+or\s+F=='delivered'/gu)].flatMap((m) => quoted(m[1] ?? ''));
    expect(sorted(early)).toEqual(sorted(methodsCollecting('any_time')));
  });
});

describe('ORD-30: nothing else spells a method', () => {
  it('has no method id as a literal in orders or checkout outside the registry', async () => {
    const root = fileURLToPath(new URL('../../src/modules', import.meta.url));
    const found: string[] = [];
    for (const module of ['orders', 'checkout']) {
      for (const file of await listFiles(`${root}/${module}`, ['.ts'])) {
        if (file.endsWith('payment-methods.ts')) continue;
        const text = await readFile(file, 'utf8');
        // A method id written as code: a single-quoted literal (HTML attributes, in double quotes, are not code).
        if (PAYMENT_METHOD_IDS.some((id) => new RegExp(`'${id}'`, 'u').test(text))) found.push(file.slice(root.length));
      }
    }
    expect(found).toEqual([]);
  });
});
