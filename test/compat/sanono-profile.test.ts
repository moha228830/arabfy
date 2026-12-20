// POST /api/sanono/:id/start also writes the store's profile (spec 12.1): the name
// in both languages and the WhatsApp number, which the storefront reads from the
// profile; the language and the currency go in with the store itself. Opening
// hours have no column in the profile: they reach the theme's settings with the
// rest of the merchant's choices. The real tables are in start-storefront.test.ts.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../src/kernel/errors.ts';
import { createStartRig, type StartRig } from './start-kit.ts';

let rig: StartRig;
beforeAll(async () => {
  rig = await createStartRig();
});
afterAll(async () => {
  await rig.close();
});
beforeEach(() => {
  rig.fakes.rows.clear();
  rig.fakes.calls.length = 0;
  rig.start.applied.length = 0;
  rig.start.operations.clear();
});

let counter = 0;
function form(extra: Record<string, unknown> = {}): Record<string, unknown> {
  counter += 1;
  return {
    operationId: `profile-op-${String(counter)}`,
    storeName: { ar: 'متجر الورد', en: 'Rose shop' },
    palette: { brand: '#1f1a17', accent: '#f2b84b' },
    fonts: { ar: 'Cairo', en: 'Inter' },
    defaultLanguage: 'en',
    country: 'KW',
    whatsapp: '5012 3456',
    hours: { ar: 'يوميًا ٩–١١', en: 'Daily 9-11' },
    ...extra,
  };
}

function profileCalls(): { kind: string; storeId: string; input: unknown }[] {
  return rig.fakes.calls
    .filter((c) => c.name === 'updateProfile')
    .map((c) => {
      const actor = c.args[0];
      if (typeof actor !== 'object' || actor === null || !('kind' in actor) || !('storeId' in actor)) throw new Error('no actor');
      return { kind: String(actor.kind), storeId: String(actor.storeId), input: c.args[1] };
    });
}

describe('a start writes the store profile', () => {
  it('gives the owner’s profile both names and the WhatsApp number, with the language and currency of the choices', async () => {
    const reply = await rig.request('POST', '/api/sanono/maida/start', { body: form() });
    expect(reply.status).toBe(200);
    const [row] = [...rig.fakes.rows.values()];
    expect(profileCalls()).toEqual([{ kind: 'owner', storeId: row?.summary.id, input: { nameAr: 'متجر الورد', nameEn: 'Rose shop', whatsapp: '+96550123456' } }]);
    expect(rig.fakes.calls.find((c) => c.name === 'createStore')?.args[1]).toMatchObject({ locale: 'en', currency: 'KWD' });
    expect(rig.start.applied[0]?.choices).toMatchObject({ hours: { ar: 'يوميًا ٩–١١', en: 'Daily 9-11' }, defaultLanguage: 'en' });
  });

  it('leaves the English name out when the page gave none', async () => {
    await rig.request('POST', '/api/sanono/maida/start', { body: form({ storeName: { ar: 'متجر الورد' } }) });
    expect(profileCalls().map((c) => c.input)).toEqual([{ nameAr: 'متجر الورد', whatsapp: '+96550123456' }]);
  });

  it('closes the store and says the start failed when the profile cannot be written, and applies no theme', async () => {
    rig.fakes.failNext('updateProfile', new AppError('internal', 'store.profile_down'));
    const reply = await rig.request('POST', '/api/sanono/maida/start', { body: form() });
    expect(reply.status).toBeGreaterThanOrEqual(500);
    expect(rig.start.applied).toHaveLength(0);
    expect([...rig.fakes.rows.values()].map((r) => r.summary.status)).toEqual(['closed']);
  });
});
