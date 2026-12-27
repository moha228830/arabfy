// ZTC-7: the four steps of getting a unit to a production certificate, against a fake ZATCA gateway that checks what the real one checks.
// Each step moves the unit one state; each failure is written on the unit in ZATCA's own words and leaves it where it was; the key and the
// certificates are kept sealed; and a store that is not a registered Saudi store has no unit.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { codeOf, createZatcaKit, ZATCA_TEST_OTP, type ZatcaKit } from './kit.ts';
import { CSR_BODY, parse } from './shapes.ts';

let kit: ZatcaKit;
beforeAll(async () => {
  kit = await createZatcaKit();
});
afterAll(async () => {
  await kit.close();
});

const secretNames = (storeId: string) => kit.rows<{ name: string }>("SELECT name FROM store_secrets WHERE store_id = $1 AND name LIKE 'app.zatca.%' ORDER BY name", [storeId]).then((r) => r.map((x) => x.name));

describe('ZTC-7: onboarding', () => {
  it('takes a unit from nothing to an active one, one state at a time, and keeps the keys sealed', async () => {
    const shop = await kit.saudiShop();
    const actor = shop.merchant.actor;
    expect((await kit.einvoice.unit(actor)).unit).toBeNull();
    expect((await kit.einvoice.saveDetails(actor, kit.details())).unit?.state).toBe('draft');
    expect((await kit.einvoice.requestCsid(actor, ZATCA_TEST_OTP)).unit?.state).toBe('csid_issued');
    expect(await secretNames(shop.merchant.storeId)).toEqual(['app.zatca.compliance_csid', 'app.zatca.compliance_secret', 'app.zatca.private_key']);
    expect((await kit.einvoice.runChecks(actor)).unit?.state).toBe('checked');
    const done = await kit.einvoice.activate(actor);
    expect(done.unit?.state).toBe('active');
    expect(await secretNames(shop.merchant.storeId)).toEqual(['app.zatca.csid', 'app.zatca.csid_secret', 'app.zatca.private_key']);
    expect((await kit.composition.apps.get(actor, 'zatca')).state).toBe('enabled');
    // The gateway saw the calls of the contract, in order, and the three sample documents.
    const calls = kit.zatca.requests.filter((r) => !r.path.includes('reporting')).map((r) => `${r.method} ${r.path.replace(/^\/e-invoicing\/[a-z-]+/u, '')}`);
    expect(calls.slice(-5)).toEqual(['POST /compliance', 'POST /compliance/invoices', 'POST /compliance/invoices', 'POST /compliance/invoices', 'POST /production/csids']);
  });

  it('refuses a step out of order, and a wrong one-time password in the right words', async () => {
    const shop = await kit.saudiShop();
    const actor = shop.merchant.actor;
    await kit.einvoice.saveDetails(actor, kit.details());
    expect(await codeOf(kit.einvoice.runChecks(actor))).toBe('einvoice.step_order');
    expect(await codeOf(kit.einvoice.requestCsid(actor, '12345'))).toBe('einvoice.otp_invalid');
    expect(await codeOf(kit.einvoice.requestCsid(actor, '654321'))).toBe('einvoice.csid_failed');
    const unit = (await kit.einvoice.unit(actor)).unit;
    expect(unit?.state).toBe('draft');
    expect(unit?.failedStep).toBe('csid');
    expect(unit?.failure?.messages.map((m) => m.code)).toContain('Invalid-OTP');
    expect(await secretNames(shop.merchant.storeId)).toEqual([]);
    // Trying again with the right password goes through and clears the failure.
    expect((await kit.einvoice.requestCsid(actor, ZATCA_TEST_OTP)).unit?.failure).toBeNull();
  });

  it('writes a failed compliance check on the unit, keeps the messages, and lets the merchant try again', async () => {
    const shop = await kit.saudiShop();
    const actor = shop.merchant.actor;
    await kit.einvoice.saveDetails(actor, kit.details());
    await kit.einvoice.requestCsid(actor, ZATCA_TEST_OTP);
    kit.zatca.queueCheck({ status: 400, json: { validationResults: { errorMessages: [{ type: 'ERROR', code: 'BR-KSA-49', message: 'The exemption reason is not allowed' }], warningMessages: [], status: 'ERROR' } } });
    expect(await codeOf(kit.einvoice.runChecks(actor))).toBe('einvoice.checks_failed');
    const unit = (await kit.einvoice.unit(actor)).unit;
    expect(unit?.state).toBe('csid_issued');
    expect(unit?.failure?.messages).toEqual([{ type: 'error', code: 'BR-KSA-49', message: 'The exemption reason is not allowed' }]);
    expect((await kit.einvoice.runChecks(actor)).unit?.state).toBe('checked');
  });

  it('calls ZATCA\'s gateway down "unavailable", not a verdict, and leaves the step to retry', async () => {
    const shop = await kit.saudiShop();
    const actor = shop.merchant.actor;
    await kit.einvoice.saveDetails(actor, kit.details());
    kit.zatca.failNext(1);
    expect(await codeOf(kit.einvoice.requestCsid(actor, ZATCA_TEST_OTP))).toBe('einvoice.csid_failed');
    expect((await kit.einvoice.unit(actor)).unit?.failure?.code).toBe('unreachable');
    expect((await kit.einvoice.requestCsid(actor, ZATCA_TEST_OTP)).unit?.state).toBe('csid_issued');
  });

  it('uses the environment the merchant chose for every call, and the template of that environment', async () => {
    const shop = await kit.saudiShop();
    const actor = shop.merchant.actor;
    await kit.einvoice.saveDetails(actor, kit.details('simulation'));
    await kit.einvoice.requestCsid(actor, ZATCA_TEST_OTP);
    const last = kit.zatca.requests.at(-1);
    expect(last?.path).toBe('/e-invoicing/simulation/compliance');
    expect(Buffer.from(parse(CSR_BODY, last?.json).csr, 'base64').toString()).toContain('BEGIN CERTIFICATE REQUEST');
  });

  it('refuses a store that is not registered for tax in Saudi Arabia, and a store of another currency', async () => {
    const notRegistered = await kit.newShop({ currency: 'SAR', registered: false });
    expect(await codeOf(kit.einvoice.saveDetails(notRegistered.merchant.actor, kit.details()))).toBe('einvoice.not_eligible');
    const egypt = await kit.newShop({ currency: 'EGP', registered: true });
    expect(await codeOf(kit.einvoice.saveDetails(egypt.merchant.actor, kit.details()))).toBe('einvoice.not_eligible');
    expect((await kit.einvoice.unit(egypt.merchant.actor)).eligible).toBe(false);
  });

  it('checks the details the way the database does and names the field', async () => {
    const shop = await kit.saudiShop();
    const bad = await kit.einvoice.saveDetails(shop.merchant.actor, { ...kit.details(), postalCode: '12' }).catch((e: unknown) => e);
    expect(bad).toMatchObject({ code: 'einvoice.details_invalid', details: { field: 'postalCode' } });
    // A reason ZATCA asks the buyer's national id for is not one the form offers: the route refuses it before any use case runs.
    expect((await kit.call(shop, 'PUT', `/v1/stores/${shop.merchant.storeId}/einvoice/unit`, { ...kit.details(), exemptionCode: 'VATEX-SA-EDU' })).status).toBe(400);
  });

  it('locks the details once the certificate was bought', async () => {
    const shop = await kit.saudiShop();
    await kit.einvoice.saveDetails(shop.merchant.actor, kit.details());
    await kit.einvoice.requestCsid(shop.merchant.actor, ZATCA_TEST_OTP);
    expect(await codeOf(kit.einvoice.saveDetails(shop.merchant.actor, kit.details()))).toBe('einvoice.unit_locked');
  });

  it('renews with a new password: a new key and certificate replace the old together, and the chain goes on', async () => {
    const shop = await kit.saudiShop();
    const actor = shop.merchant.actor;
    await kit.onboard(shop);
    await kit.invoice(shop);
    await kit.einvoice.signDue();
    const before = await kit.row<{ envelope: string }>("SELECT envelope FROM store_secrets WHERE store_id = $1 AND name = 'app.zatca.private_key'", [shop.merchant.storeId]);
    expect((await kit.einvoice.renew(actor, ZATCA_TEST_OTP)).unit?.state).toBe('active');
    const after = await kit.row<{ envelope: string }>("SELECT envelope FROM store_secrets WHERE store_id = $1 AND name = 'app.zatca.private_key'", [shop.merchant.storeId]);
    expect(after?.envelope).not.toBe(before?.envelope);
    await kit.invoice(shop);
    await kit.einvoice.signDue();
    const chain = await kit.rows<{ icv: string }>('SELECT icv::text FROM einvoice_submissions WHERE store_id = $1 ORDER BY icv', [shop.merchant.storeId]);
    expect(chain.map((c) => c.icv)).toEqual(['1', '2']);
    expect(await codeOf(kit.einvoice.renew(actor, '1'))).toBe('einvoice.otp_invalid');
  });

  it('may not remove the app while its unit is active, but may pause it', async () => {
    const shop = await kit.saudiShop();
    await kit.onboard(shop);
    expect(await codeOf(kit.composition.apps.remove(shop.merchant.actor, 'zatca'))).not.toBe('no refusal');
    await kit.composition.apps.pause(shop.merchant.actor, 'zatca');
    expect((await kit.composition.apps.get(shop.merchant.actor, 'zatca')).state).toBe('paused');
  });
});
