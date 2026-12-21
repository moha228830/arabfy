// The rules of the sales screens that need no screen: what each order action asks of the merchant and the body it
// sends, and what a coupon, a zone, the cash fee, the order settings and a blocked number must look like before
// the server is asked. The server checks all of it again; these refuse early, in the merchant's words.
import { describe, expect, it } from 'vitest';
import { ACTION_ORDER, EMPTY_FORM, actionBody, needsOf, problemOf, toneOf, visibleActions } from '../../apps/panel/src/lib/orders.ts';
import { blockBody, codBody, couponBody, orderSettingsBody, zoneBody } from '../../apps/panel/src/lib/sales-forms.ts';
import type { CouponForm } from '../../apps/panel/src/lib/sales-forms.ts';
import { isMessageKey } from '../../apps/panel/src/lib/i18n.ts';

const form = (over: Partial<typeof EMPTY_FORM> = {}) => ({ ...EMPTY_FORM, ...over });

describe('what an action asks for', () => {
  it('asks nothing for the plain moves, and they need no confirmation', () => {
    for (const action of ['confirm', 'prepare', 'deliver', 'collect'] as const) {
      expect(needsOf(action, { paymentStatus: 'pending' }), action).toEqual({ reason: 'none', refund: false, restock: false, courier: false, confirm: false });
    }
  });

  it('asks for the refund tick exactly when money was collected, for a cancel and for a return to the store', () => {
    expect(needsOf('cancel', { paymentStatus: 'collected' }).refund).toBe(true);
    expect(needsOf('cancel', { paymentStatus: 'pending' }).refund).toBe(false);
    expect(needsOf('back', { paymentStatus: 'collected' }).refund).toBe(true);
    expect(needsOf('back', { paymentStatus: 'pending' }).refund).toBe(false);
  });

  it('always asks for the refund tick and the restock choice on a return after delivery', () => {
    expect(needsOf('return_after', { paymentStatus: 'collected' })).toMatchObject({ refund: true, restock: true, confirm: true });
  });

  it('asks for the courier on a shipment and its retry, and for a written reason on both corrections', () => {
    expect(needsOf('ship', { paymentStatus: 'pending' }).courier).toBe(true);
    expect(needsOf('retry', { paymentStatus: 'pending' }).courier).toBe(true);
    expect(needsOf('fix_uncollect', { paymentStatus: 'collected' }).reason).toBe('required');
    expect(needsOf('fix_undeliver', { paymentStatus: 'pending' }).reason).toBe('required');
  });

  it('confirms the ones that end or undo something', () => {
    for (const action of ['reject', 'cancel', 'fail', 'back', 'fix_uncollect', 'fix_undeliver', 'return_after'] as const) expect(needsOf(action, { paymentStatus: 'pending' }).confirm, action).toBe(true);
  });
});

describe('what an action sends', () => {
  it('refuses a cancel of a manually paid order until the refund is ticked, then sends the tick with the reason', () => {
    const needs = needsOf('cancel', { paymentStatus: 'collected' });
    expect(problemOf(needs, form({ reason: 'طلب العميل' }))).toBe('refund');
    expect(problemOf(needs, form({ reason: 'طلب العميل', refunded: true }))).toBeUndefined();
    expect(actionBody(needs, form({ reason: ' طلب العميل ', refunded: true }))).toEqual({ reason: 'طلب العميل', refundedToCustomer: true });
  });

  it('sends nothing but what the endpoint takes: no tick for an unpaid cancel, no blank reason', () => {
    const needs = needsOf('cancel', { paymentStatus: 'pending' });
    expect(actionBody(needs, form({ refunded: true }))).toEqual({});
    expect(actionBody(needsOf('confirm', { paymentStatus: 'pending' }), form({ reason: 'x' }))).toEqual({});
  });

  it('requires the reason of a correction and trims it', () => {
    const needs = needsOf('fix_uncollect', { paymentStatus: 'collected' });
    expect(problemOf(needs, form({ reason: '   ' }))).toBe('reason');
    expect(actionBody(needs, form({ reason: ' خطأ ' }))).toEqual({ reason: 'خطأ' });
  });

  it('sends the restock choice and the tick of a return, with the reason only when written', () => {
    const needs = needsOf('return_after', { paymentStatus: 'collected' });
    expect(problemOf(needs, form())).toBe('refund');
    expect(actionBody(needs, form({ refunded: true, restock: true }))).toEqual({ refundedToCustomer: true, restock: true });
    expect(actionBody(needs, form({ refunded: true, reason: 'مقاس خاطئ' }))).toEqual({ refundedToCustomer: true, restock: false, reason: 'مقاس خاطئ' });
  });

  it('sends the courier fields that were written', () => {
    const needs = needsOf('ship', { paymentStatus: 'pending' });
    expect(actionBody(needs, form({ courierName: ' أرامكس ', trackingNumber: '' }))).toEqual({ courierName: 'أرامكس' });
    expect(actionBody(needs, form())).toEqual({});
  });
});

describe('which buttons show', () => {
  it('shows only what the server allows, in the panel’s order, and drops what it does not know', () => {
    expect(visibleActions(['cancel', 'ship', 'confirm', 'expire', 'nonsense'], 'owner')).toEqual(['confirm', 'ship', 'cancel']);
    expect(ACTION_ORDER).toContain('return_after');
  });

  it('keeps the owner’s corrections from staff, who would only be refused', () => {
    expect(visibleActions(['fix_uncollect', 'fix_undeliver', 'prepare'], 'staff')).toEqual(['prepare']);
    expect(visibleActions(['fix_uncollect', 'fix_undeliver'], 'owner')).toEqual(['fix_uncollect', 'fix_undeliver']);
  });

  it('says the tone of a status for its pill', () => {
    expect(toneOf('completed')).toBe('live');
    expect(toneOf('pending_confirmation')).toBe('warn');
    expect(toneOf('cancelled')).toBe('fail');
    expect(toneOf('delivery_failed')).toBe('fail');
    expect(toneOf('preparing')).toBe('');
  });
});

describe('a coupon', () => {
  const base: CouponForm = { code: 'WELCOME10', kind: 'percent', percent: '10', amount: '', maxUses: '', expires: '' };
  const errors = (over: Partial<CouponForm>) => {
    const made = couponBody({ ...base, ...over }, 'SAR');
    return made.ok ? {} : made.errors;
  };

  it('becomes the body the server takes: a percent, no amount, no limit, no expiry', () => {
    expect(couponBody(base, 'SAR')).toEqual({ ok: true, body: { code: 'WELCOME10', kind: 'percent', percent: '10', amountMinor: null, maxUses: null, expiresAt: null } });
  });

  it('turns a fixed amount into minor units, a limit into a number and a day into the end of that day', () => {
    const made = couponBody({ ...base, kind: 'fixed', amount: '٥٫٥٠', maxUses: '100', expires: '2030-12-31' }, 'SAR');
    expect(made).toEqual({ ok: true, body: { code: 'WELCOME10', kind: 'fixed', percent: null, amountMinor: '550', maxUses: 100, expiresAt: '2030-12-31T23:59:59.000Z' } });
  });

  it('refuses a code with a space, a percent of zero or over a hundred, a fixed amount of zero, and a limit that is not a whole positive number', () => {
    expect(errors({ code: 'two words' })).toHaveProperty('code');
    expect(errors({ code: '' })).toHaveProperty('code');
    expect(errors({ percent: '0' })).toHaveProperty('value');
    expect(errors({ percent: '100.5' })).toHaveProperty('value');
    expect(errors({ percent: '' })).toHaveProperty('value');
    expect(errors({ kind: 'fixed', amount: '0' })).toHaveProperty('value');
    expect(errors({ maxUses: '0' })).toHaveProperty('maxUses');
    expect(errors({ maxUses: '2.5' })).toHaveProperty('maxUses');
    expect(errors({ expires: 'soon' })).toHaveProperty('expires');
    expect(errors({})).toEqual({});
  });

  it('names every refusal with a sentence the catalogue has', () => {
    const made = couponBody({ ...base, code: '', percent: '', maxUses: 'x', expires: 'y' }, 'SAR');
    expect(made.ok).toBe(false);
    if (!made.ok) for (const key of Object.values(made.errors)) expect(isMessageKey(key), key).toBe(true);
  });
});

describe('a delivery zone', () => {
  const base = { nameAr: 'جدة', nameEn: '', fee: '15', freeThreshold: '', active: true };

  it('becomes the body the server takes, money in minor units', () => {
    expect(zoneBody(base, 'SAR')).toEqual({ ok: true, body: { nameAr: 'جدة', feeMinor: '1500', freeThresholdMinor: null, active: true } });
    expect(zoneBody({ ...base, nameEn: 'Jeddah', freeThreshold: '300' }, 'KWD')).toEqual({ ok: true, body: { nameAr: 'جدة', nameEn: 'Jeddah', feeMinor: '15000', freeThresholdMinor: '300000', active: true } });
  });

  it('wants a name in one language at least, and a fee that is a price', () => {
    expect(zoneBody({ ...base, nameAr: ' ' }, 'SAR')).toMatchObject({ ok: false, errors: { name: expect.any(String) } });
    expect(zoneBody({ ...base, fee: '' }, 'SAR')).toMatchObject({ ok: false, errors: { fee: expect.any(String) } });
    expect(zoneBody({ ...base, fee: '1.234' }, 'SAR')).toMatchObject({ ok: false, errors: { fee: expect.any(String) } });
    expect(zoneBody({ ...base, freeThreshold: 'abc' }, 'SAR')).toMatchObject({ ok: false, errors: { freeThreshold: expect.any(String) } });
    expect(zoneBody({ ...base, nameAr: 'x'.repeat(101) }, 'SAR')).toMatchObject({ ok: false, errors: { name: expect.any(String) } });
  });
});

describe('the cash fee', () => {
  it('is a price when on, and may stay empty when off', () => {
    expect(codBody({ enabled: true, fee: '10' }, 'SAR')).toEqual({ ok: true, body: { codFeeEnabled: true, codFeeMinor: '1000' } });
    expect(codBody({ enabled: false, fee: '' }, 'SAR')).toEqual({ ok: true, body: { codFeeEnabled: false, codFeeMinor: '0' } });
    expect(codBody({ enabled: true, fee: '' }, 'SAR')).toMatchObject({ ok: false, errors: { fee: expect.any(String) } });
  });
});

describe('the order settings', () => {
  const base = { confirmTimeoutHours: '24', lineQuantityCap: '10', autoConfirm: false, manualPaymentInstructions: 'حوّل', manualPaymentInstructionsEn: 'Transfer', whatsappButton: false, whatsappNumber: '' };

  it('sends numbers as numbers', () => {
    expect(orderSettingsBody(base)).toEqual({ ok: true, body: { confirmTimeoutHours: 24, lineQuantityCap: 10, autoConfirm: false, manualPaymentInstructions: 'حوّل', manualPaymentInstructionsEn: 'Transfer', whatsappButton: false, whatsappNumber: '' } });
  });

  it('holds the time to confirm to 6 through 168 hours and the cap to 1 through 1000', () => {
    for (const hours of ['5', '169', '6.5', '', 'x']) expect(orderSettingsBody({ ...base, confirmTimeoutHours: hours }), hours).toMatchObject({ ok: false, errors: { timeout: expect.any(String) } });
    for (const hours of ['6', '168']) expect(orderSettingsBody({ ...base, confirmTimeoutHours: hours }).ok, hours).toBe(true);
    for (const cap of ['0', '1001', '']) expect(orderSettingsBody({ ...base, lineQuantityCap: cap }), cap).toMatchObject({ ok: false, errors: { cap: expect.any(String) } });
  });

  it('wants the number before the WhatsApp button is turned on, and the instructions within 2000 characters', () => {
    expect(orderSettingsBody({ ...base, whatsappButton: true })).toMatchObject({ ok: false, errors: { whatsapp: expect.any(String) } });
    expect(orderSettingsBody({ ...base, whatsappButton: true, whatsappNumber: '0500000001' }).ok).toBe(true);
    expect(orderSettingsBody({ ...base, manualPaymentInstructions: 'x'.repeat(2001) })).toMatchObject({ ok: false, errors: { instructions: expect.any(String) } });
  });
});

describe('a blocked number', () => {
  it('needs a number, and takes a reason of up to 300 characters', () => {
    expect(blockBody({ phone: ' 0500000009 ', reason: ' تكرار ' })).toEqual({ ok: true, body: { phone: '0500000009', reason: 'تكرار' } });
    expect(blockBody({ phone: '0500000009', reason: '' })).toEqual({ ok: true, body: { phone: '0500000009' } });
    expect(blockBody({ phone: ' ', reason: '' })).toMatchObject({ ok: false, errors: { phone: expect.any(String) } });
    expect(blockBody({ phone: '1', reason: 'x'.repeat(301) })).toMatchObject({ ok: false, errors: { reason: expect.any(String) } });
  });
});
