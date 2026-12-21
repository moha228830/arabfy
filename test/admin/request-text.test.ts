// The queue of requests reads a plan by its name, not by its code: the text a merchant's upgrade request was
// stored with says «starter», and the admin sees «الأساسية» / «Starter».
import { describe, expect, it } from 'vitest';
import { requestNeed } from '../../apps/admin/src/request-text.ts';

const STORED = 'طلب ترقية الباقة. الباقة الحالية: starter. المتجر: متجر الشموع. البريد: owner@example.com';

describe('the text of a request', () => {
  it('names the plan of an upgrade request in the console language', () => {
    expect(requestNeed('ar', 'plan-upgrade', STORED)).toBe('طلب ترقية الباقة. الباقة الحالية: الأساسية. المتجر: متجر الشموع. البريد: owner@example.com');
    expect(requestNeed('en', 'plan-upgrade', STORED)).toContain(': Starter.');
    expect(requestNeed('ar', 'plan-upgrade', STORED.replace('starter', 'growth'))).toContain('النمو');
    expect(requestNeed('en', 'plan-upgrade', STORED.replace('starter', 'scale'))).toContain('Scale');
  });

  it('leaves alone a plan nobody named, any other kind of request, and text with no plan in it', () => {
    expect(requestNeed('ar', 'plan-upgrade', STORED.replace('starter', 'custom'))).toContain('custom');
    expect(requestNeed('ar', 'build', STORED)).toBe(STORED);
    expect(requestNeed('ar', 'plan-upgrade', 'أريد باقة أكبر')).toBe('أريد باقة أكبر');
  });
});
