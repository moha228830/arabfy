// Every write the log can hold has words in Arabic and English (spec 18.13, ACT-2): the store routes the application
// declares, and the actions the modules write themselves. A new one without words fails here.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { describeAction, hasLabel } from '../../src/modules/activity/index.ts';
import { CATEGORIES, LABELS } from '../../src/modules/activity/domain/labels.ts';
import { createFixture } from '../support/http-fixture.ts';
import { MODULE_ROUTE_PLUGINS } from '../support/module-routes.ts';

const SRC = fileURLToPath(new URL('../../src', import.meta.url));

function sources(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(folder, entry.name)) : entry.name.endsWith('.ts') ? [join(folder, entry.name)] : [],
  );
}

async function writeRoutes(): Promise<string[]> {
  const fx = await createFixture({ bare: true, extra: MODULE_ROUTE_PLUGINS });
  const keys = fx.routes().filter((r) => r.access.kind === 'store' && r.method !== 'GET').map((r) => `${r.method} ${r.path}`);
  await fx.server.close();
  return keys;
}

describe('the words of the activity log', () => {
  it('cover every store route that writes', async () => {
    const keys = await writeRoutes();
    expect(keys.length).toBeGreaterThan(100);
    expect(keys.filter((key) => !hasLabel(key))).toEqual([]);
  });

  it('cover every action a module writes itself', () => {
    const actions = new Set<string>();
    for (const file of sources(SRC)) {
      // `action: 'x.y'` and `action: cond ? 'x.y' : 'x.z'`: every module writes its line with that field.
      for (const [, expression] of readFileSync(file, 'utf8').matchAll(/\baction: ([^,\n}]*)/gu)) {
        for (const [, action] of (expression ?? '').matchAll(/'([a-z_]+(?:\.[a-z_]+)+)'/gu)) if (action !== undefined) actions.add(action);
      }
    }
    // The money ledger names its line after the row's kind.
    for (const kind of ['capture', 'refund', 'correction']) actions.add(`payment.${kind}`);
    // Written inside its own statement, not through the `action` field.
    actions.add('customer.erased');
    expect(actions.size).toBeGreaterThan(30);
    expect([...actions].filter((action) => !hasLabel(action))).toEqual([]);
  });

  it('are both languages for every entry, and a line of a kind with none still reads as something', () => {
    for (const category of CATEGORIES) {
      for (const [key, [ar, en]] of Object.entries(LABELS[category] ?? {})) {
        expect(ar, key).toMatch(/[؀-ۿ]/u);
        expect(en, key).toMatch(/^[\x20-\x7E’]+$/u);
      }
    }
    expect(describeAction('TOOL write_page')).toEqual({ category: 'ai', words: ['أداة الذكاء الاصطناعي: write_page', 'AI tool: write_page'] });
    expect(describeAction('GET /v1/stores/:storeId/x').words[1]).toBe('Tried to view');
    expect(describeAction('something.new').words[1]).toBe('Action');
  });
});
