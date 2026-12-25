// PLT-8: the three gates that keep m18's corrections from coming back, each seen on a small tree that breaks it and one
// that does not, and their allowlists held where m18 left them.
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { check as checkHttp } from '../../tools/gates/http-in-application.gate.ts';
import { ALLOWLIST, MAX_METHODS, check as checkPorts, readPortAllowlist } from '../../tools/gates/port-size.gate.ts';
import { check as checkStatuses } from '../../tools/gates/status-literals.gate.ts';
import { interfaceMethods } from '../../tools/gates/lib/interfaces.ts';
import { makeTree, removeTrees } from './tree.ts';

afterEach(removeTrees);

const repo = fileURLToPath(new URL('../..', import.meta.url));

describe('http stays out of the application layer', () => {
  it('refuses the web framework, a module http file, and a kernel http helper that loads the framework', async () => {
    const root = await makeTree({
      'src/modules/shop/application/a.ts': "import { Hono } from 'hono';\n",
      'src/modules/shop/application/b.ts': "import { page } from '../http/page.ts';\n",
      'src/modules/shop/application/c.ts': "import { ctx } from '../../../kernel/http/ctx.ts';\n",
      'src/modules/shop/application/d.ts': "import type { IncomingMessage } from 'node:http';\n",
      'src/modules/shop/http/page.ts': 'export const page = 1;\n',
      'src/kernel/http/ctx.ts': "import type { Context } from 'hono';\nexport const ctx = 1;\n",
    });
    const problems = await checkHttp(root);
    expect(problems).toHaveLength(4);
    expect(problems.join('\n')).toMatch(/a\.ts:1.*hono/u);
    expect(problems.join('\n')).toMatch(/b\.ts:1.*http layer/u);
  });

  it('lets the application use a pure kernel http helper, and lets the http layer use the framework', async () => {
    const root = await makeTree({
      'src/modules/shop/application/a.ts': "import { storeOrigin } from '../../../kernel/http/urls.ts';\n",
      'src/kernel/http/urls.ts': 'export const storeOrigin = 1;\n',
      'src/modules/shop/http/page.ts': "import { Hono } from 'hono';\n",
    });
    expect(await checkHttp(root)).toEqual([]);
  });
});

describe('order statuses are decided in their own file', () => {
  it('refuses a comparison to a value only the order machines use, outside them', async () => {
    const root = await makeTree({
      'src/modules/shop/application/a.ts': "if (order.status === 'pending_confirmation') go();\n",
      'src/modules/shop/http/b.ts': "switch (f) { case 'out_for_delivery': break; }\n",
      'src/modules/shop/domain/c.ts': "const paid = 'collected' !== p;\n",
    });
    const problems = await checkStatuses(root);
    expect(problems).toHaveLength(3);
  });

  it('leaves the machines file, infra SQL, label tables and the words other machines share', async () => {
    const root = await makeTree({
      'src/modules/orders/domain/machines.ts': "export const awaits = (s) => s === 'pending_confirmation';\n",
      'src/modules/shop/infra/sql.ts': "const q = x === 'delivered';\n",
      'src/modules/shop/http/labels.ts': "export const words = { delivered: 'delivered' };\n",
      'src/modules/shop/application/job.ts': "if (job.state === 'cancelled' || job.state === 'completed') go();\n",
    });
    expect(await checkStatuses(root)).toEqual([]);
  });
});

const port = (methods: number): string =>
  `export interface ShopTx {\n  readonly name: string;\n${Array.from({ length: methods }, (_, i) => `  m${i}(id: string): Promise<void>;`).join('\n')}\n}\n`;

describe('ports stay small', () => {
  it('counts methods, typed functions and generic methods, never data fields or comments', () => {
    const counted = interfaceMethods(
      [
        'export interface A {',
        '  readonly id: string;',
        '  // done(): void;',
        '  find(id: string): Promise<Row | undefined>;',
        '  list<T>(',
        '    filter: T,',
        '  ): Promise<T[]>;',
        '  readonly hook: (x: number) => void;',
        '  maybe?(): void;',
        '  nested: { inner(): void };',
        '}',
      ].join('\n'),
    );
    expect(counted).toEqual([{ name: 'A', line: 1, methods: 4 }]);
  });

  it(`refuses a port over ${MAX_METHODS} methods, and one in the allowlist that grows`, async () => {
    const root = await makeTree({
      'src/modules/shop/application/ports.ts': port(MAX_METHODS + 1),
      'src/modules/cart/application/ports.ts': port(MAX_METHODS + 3),
      [ALLOWLIST]: JSON.stringify([{ file: 'src/modules/cart/application/ports.ts', interface: 'ShopTx', methods: MAX_METHODS + 2, reason: 'old' }]),
    });
    const problems = await checkPorts(root);
    expect(problems).toHaveLength(2);
    expect(problems.join('\n')).toContain('grew to 23');
  });

  it('makes an allowed port that shrank lower its record, and drops an entry that is gone or back under the limit', async () => {
    const root = await makeTree({
      'src/modules/cart/application/ports.ts': port(MAX_METHODS + 1),
      'src/modules/shop/application/ports.ts': port(MAX_METHODS),
      [ALLOWLIST]: JSON.stringify([
        { file: 'src/modules/cart/application/ports.ts', interface: 'ShopTx', methods: MAX_METHODS + 5, reason: 'old' },
        { file: 'src/modules/shop/application/ports.ts', interface: 'ShopTx', methods: MAX_METHODS + 1, reason: 'old' },
        { file: 'src/modules/gone/application/ports.ts', interface: 'ShopTx', methods: 30, reason: 'old' },
      ]),
    });
    const problems = await checkPorts(root);
    expect(problems).toHaveLength(3);
  });

  it('refuses an entry with no reason', async () => {
    const root = await makeTree({ [ALLOWLIST]: JSON.stringify([{ file: 'x.ts', interface: 'X', methods: 30, reason: ' ' }]) });
    expect(await checkPorts(root)).toHaveLength(1);
  });

  it('leaves a large interface that is not a port', async () => {
    const root = await makeTree({ 'src/modules/shop/application/service.ts': port(40) });
    expect(await checkPorts(root)).toEqual([]);
  });
});

describe('the allowlists do not grow', () => {
  it('keeps the port allowlist to the three transactions m18 found, at no more methods than then', async () => {
    const { entries, problems } = await readPortAllowlist(repo);
    expect(problems).toEqual([]);
    expect(entries.length).toBeLessThanOrEqual(3);
    const ceiling = new Map([
      ['CatalogTransaction', 43],
      ['ContentTransaction', 30],
      ['IdentityTx', 36],
    ]);
    for (const entry of entries) expect(entry.methods).toBeLessThanOrEqual(ceiling.get(entry.interface) ?? 0);
  });

  it('passes on this repository, with no exceptions for http or statuses', async () => {
    expect(await checkHttp(repo)).toEqual([]);
    expect(await checkStatuses(repo)).toEqual([]);
    expect(await checkPorts(repo)).toEqual([]);
  });
});
