// APP-7 (spec 18.4): payment and shipping apps are in every plan; the other kinds come with a better plan. An app installed under
// a better plan keeps working when the plan goes down: it can be paused, resumed and removed, and takes its work; only a new
// install is refused. The kinds of the other apps are tried with an app of this test, because the catalogue has payment apps only.
import { switchOnPaymentMethod } from '../../src/modules/checkout/infra/owner-sql.ts';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppsService, type AppManifest, type KindAdapter } from '../../src/modules/apps/index.ts';
import { createPostgresApps } from '../../src/modules/apps/infra/postgres-apps.ts';
import { createPlansService } from '../../src/modules/plans/index.ts';
import { planRepository } from '../../src/compose/plan-repository.ts';
import { admin as adminPrincipal } from '../stores/kit.ts';
import { MOYASAR_FIELDS, closeRig, createAppsRig, refusal, type AppsRig } from './kit.ts';

const WORDS = { ar: 'نص', en: 'text' };
function notifier(id: string): AppManifest {
  return {
    id, kind: 'notifications', name: WORDS, description: WORDS,
    fields: [{ key: 'token', label: WORDS, secret: true, required: true, maxLength: 80 }],
    events: [], plans: ['growth', 'scale'], countries: ['SA'], currencies: ['SAR'], hosts: ['api.notify-example.test'],
  };
}
const ADAPTER: KindAdapter = {
  kind: 'notifications',
  verify: () => Promise.resolve({ ok: true }),
  read: () => Promise.resolve(undefined),
  apply: () => Promise.resolve(),
  hasOpenWork: () => Promise.resolve(false),
};

let rig: AppsRig;
let apps: ReturnType<typeof createAppsService>;
let plans: ReturnType<typeof createPlansService>;
const sealed = new Map<string, string>();

beforeAll(async () => {
  rig = await createAppsRig();
  const db = rig.catalog.stores.td.db;
  plans = createPlansService({ repository: planRepository(db), clock: rig.catalog.stores.clock });
  apps = createAppsService({
    repository: createPostgresApps(db, switchOnPaymentMethod),
    manifests: [notifier('notify_a'), notifier('notify_b')],
    kinds: [ADAPTER],
    vault: {
      put: (storeId, name, value) => Promise.resolve(void sealed.set(`${storeId}/${name}`, value)),
      get: (storeId, name) => Promise.resolve(sealed.get(`${storeId}/${name}`)),
      remove: (storeId, name) => Promise.resolve(void sealed.delete(`${storeId}/${name}`)),
    },
    httpFor: () => ({ request: () => Promise.reject(new Error('no network')) }),
    publicApi: 'https://api.arabfy.test',
    clock: rig.catalog.stores.clock,
    newId: randomUUID,
  });
});
afterAll(async () => {
  await closeRig(rig);
});

const move = (plan: 'starter' | 'growth' | 'scale'): Promise<unknown> => plans.changePlan(adminPrincipal(), { accountId: rig.shop.owner.id, plan });

describe('APP-7: apps and plans', () => {
  it('lets every plan install a payment app, and refuses the other kinds on the first plan', async () => {
    for (const plan of ['starter', 'growth', 'scale'] as const) {
      await move(plan);
      const list = await rig.composition.apps.get(rig.merchant, 'moyasar');
      expect(list.installable, plan).toBe(true);
    }
    await move('starter');
    expect(await refusal(apps.install(rig.merchant, 'notify_a'))).toBe('apps.plan_not_allowed');
  });

  it('keeps an enabled app working after a downgrade, and refuses only a new install', async () => {
    await move('growth');
    await apps.install(rig.merchant, 'notify_a');
    await apps.configure(rig.merchant, 'notify_a', { token: 'token-0123456789abcdef' });
    await apps.enable(rig.merchant, 'notify_a');
    await move('starter');
    // What was installed still lives: its view, a pause, a resume, a change of keys.
    expect((await apps.get(rig.merchant, 'notify_a')).state).toBe('enabled');
    await apps.pause(rig.merchant, 'notify_a');
    await apps.resume(rig.merchant, 'notify_a');
    await apps.configure(rig.merchant, 'notify_a', { token: 'token-fedcba9876543210' });
    expect((await apps.get(rig.merchant, 'notify_a')).state).toBe('enabled');
    // A new one is not.
    expect(await refusal(apps.install(rig.merchant, 'notify_b'))).toBe('apps.plan_not_allowed');
    expect((await apps.get(rig.merchant, 'notify_b')).installable).toBe(false);
    // Removing is always possible, and after it the app is as new: a fresh install is the plan's to refuse.
    await apps.pause(rig.merchant, 'notify_a');
    await apps.remove(rig.merchant, 'notify_a');
    expect(await refusal(apps.install(rig.merchant, 'notify_a'))).toBe('apps.plan_not_allowed');
  });

  it('keeps a payment gateway through a plan change in either direction', async () => {
    await move('scale');
    await rig.composition.apps.install(rig.merchant, 'moyasar');
    await rig.composition.apps.configure(rig.merchant, 'moyasar', MOYASAR_FIELDS);
    await rig.composition.apps.enable(rig.merchant, 'moyasar');
    await move('starter');
    expect((await rig.composition.apps.get(rig.merchant, 'moyasar')).state).toBe('enabled');
    const gateway = await rig.composition.apps.resolveGateway(rig.shop.storeId, 'card', 'new');
    expect(gateway?.manifest.id).toBe('moyasar');
  });
});
