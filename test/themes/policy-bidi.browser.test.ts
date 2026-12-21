// Audit round 5 (item 1): drawn in a right-to-left page, the phone number a policy template inserts reads «+966…» with the plus
// on its left, as in the footer, not «966…+». Measured in Chromium on the characters' own boxes.
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { templateFor, type PolicyProfile } from '../../src/modules/policies/domain/store-policies.ts';

const PROFILE: PolicyProfile = { nameAr: 'متجر الأناقة', nameEn: 'Elegance', email: 'hello@shop.example', phone: '+966112345678', whatsapp: '+966501234567', primaryLocale: 'ar' };
let browser: Browser;

beforeAll(async () => {
  browser = await chromium.launch();
});
afterAll(async () => {
  await browser?.close();
});

describe('a phone number in an Arabic policy', () => {
  it('is drawn with its plus before its digits, as the footer shows it', async () => {
    const page = await browser.newPage({ viewport: { width: 390, height: 800 } });
    await page.setContent('<!doctype html><html lang="ar" dir="rtl"><body><p id="t" style="white-space:pre-wrap;font:16px sans-serif"></p></body></html>');
    await page.evaluate((text) => {
      const el = document.getElementById('t');
      if (el !== null) el.textContent = text;
    }, templateFor('contact', PROFILE).bodyAr);
    const order = await page.evaluate(() => {
      const node = document.getElementById('t')?.firstChild;
      if (node === null || node === undefined) return undefined;
      const text = node.textContent ?? '';
      const at = text.indexOf('+966501234567');
      const x = (index: number): number => {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return range.getBoundingClientRect().left;
      };
      return { plus: x(at), first: x(at + 1), last: x(at + 12) };
    });
    await page.close();
    expect(order).toBeDefined();
    expect(order?.plus, 'the plus is left of the first digit').toBeLessThan(order?.first ?? 0);
    expect(order?.first, 'the digits run left to right').toBeLessThan(order?.last ?? 0);
  });
});
