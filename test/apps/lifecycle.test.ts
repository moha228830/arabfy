// APP-2 (spec 18.4): an app moves installed → configured → enabled → paused → removed, per store; each move is checked against
// the life, and each is written to the activity log in the transaction that makes it. Enabling asks the provider whether the keys
// are good, and a refusal leaves the app where it was.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOYASAR_FIELDS, appAudit, closeRig, createAppsRig, installState, refusal, type AppsRig } from './kit.ts';

let rig: AppsRig;
beforeAll(async () => {
  rig = await createAppsRig();
});
afterAll(async () => {
  await closeRig(rig);
});

describe('APP-2: the life of an app in one store', () => {
  it('is not installed until the merchant installs it, and lists the apps that serve the store country', async () => {
    const list = await rig.composition.apps.list(rig.merchant);
    expect(list.apps.map((a) => [a.id, a.state])).toEqual([
      ['moyasar', 'not_installed'],
      ['myfatoorah', 'not_installed'],
      ['aramex', 'not_installed'],
      ['oto', 'not_installed'],
      ['zatca', 'not_installed'],
      ['meta_pixel', 'not_installed'],
      ['tiktok_pixel', 'not_installed'],
      ['snap_pixel', 'not_installed'],
      ['google_tag', 'not_installed'],
      ['whatsapp', 'not_installed'],
    ]);
    // A Saudi store is not offered the Egyptian gateway, and cannot install it by name either.
    expect(await refusal(rig.composition.apps.install(rig.merchant, 'paymob'))).toBe('apps.country_not_served');
  });

  it('goes installed → configured → enabled → paused → enabled → paused → removed, writing one audit row per step', async () => {
    const apps = rig.composition.apps;
    await apps.install(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('installed');
    await apps.configure(rig.merchant, 'moyasar', MOYASAR_FIELDS);
    expect(await installState(rig, 'moyasar')).toBe('configured');
    await apps.enable(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('enabled');
    await apps.pause(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('paused');
    await apps.resume(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('enabled');
    await apps.pause(rig.merchant, 'moyasar');
    await apps.remove(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('removed');
    expect(await appAudit(rig)).toEqual(['app.installed', 'app.configured', 'app.enabled', 'app.paused', 'app.resumed', 'app.paused', 'app.removed']);
  });

  it('refuses a step the life does not allow, and writes nothing for it', async () => {
    const apps = rig.composition.apps;
    const before = (await appAudit(rig)).length;
    // Removed: nothing but a fresh install is possible.
    expect(await refusal(apps.enable(rig.merchant, 'moyasar'))).toBe('apps.not_installed');
    expect(await refusal(apps.pause(rig.merchant, 'moyasar'))).toBe('apps.not_installed');
    await apps.install(rig.merchant, 'moyasar');
    expect(await refusal(apps.enable(rig.merchant, 'moyasar'))).toBe('apps.step_not_allowed');
    expect(await refusal(apps.pause(rig.merchant, 'moyasar'))).toBe('apps.step_not_allowed');
    expect(await refusal(apps.install(rig.merchant, 'moyasar'))).toBe('apps.already_installed');
    expect(await refusal(apps.install(rig.merchant, 'nobody'))).toBe('apps.not_found');
    expect((await appAudit(rig)).length).toBe(before + 1);
  });

  it('refuses to enable when the provider says the keys are wrong, and records the refusal', async () => {
    const apps = rig.composition.apps;
    await apps.configure(rig.merchant, 'moyasar', { secret_key: 'sk_test_WrongWrong123456', webhook_secret: MOYASAR_FIELDS.webhook_secret });
    expect(await refusal(apps.enable(rig.merchant, 'moyasar'))).toBe('apps.keys_rejected');
    expect(await installState(rig, 'moyasar')).toBe('configured');
    expect((await appAudit(rig)).at(-1)).toBe('app.enable_refused');
  });

  it('says the provider is unreachable when it is down, and stays where it was', async () => {
    const apps = rig.composition.apps;
    await apps.configure(rig.merchant, 'moyasar', MOYASAR_FIELDS);
    rig.moyasar.failNext(1);
    expect(await refusal(apps.enable(rig.merchant, 'moyasar'))).toBe('apps.provider_unreachable');
    expect(await installState(rig, 'moyasar')).toBe('configured');
    await apps.enable(rig.merchant, 'moyasar');
    expect(await installState(rig, 'moyasar')).toBe('enabled');
  });

  it('keeps one store apart from another', async () => {
    const other = await rig.catalog.stores.td.admin.query('SELECT count(*)::int AS n FROM app_installs');
    expect(other.rows[0]?.n).toBeGreaterThan(0);
    const stranger = { ...rig.merchant, storeId: '99999999-9999-4999-8999-999999999999' };
    expect(await refusal(rig.composition.apps.enable(stranger, 'moyasar'))).not.toBe('no refusal');
  });

  it('refuses a caller without the scope or without a session', async () => {
    const apps = rig.composition.apps;
    expect(await refusal(apps.list(undefined))).toBe('actor.missing');
    expect(await refusal(apps.install({ ...rig.merchant, scopes: new Set() }, 'paymob'))).toBe('actor.scope_missing');
  });
});
