// The phone normaliser, ported from nobel with its own cases (spec 10.2: the number is
// written one way before it is kept, and the store's country is the default).
import { describe, expect, it } from 'vitest';
import { CURRENCY_CODES } from '../../src/kernel/money/currencies.ts';
import { CURRENCY_CALLING_CODE, PHONE_COUNTRIES, asciiDigits, normalizeLocalPhone, normalizePhoneFor } from '../../src/kernel/phone.ts';

describe('phone numbers, one rule per country', () => {
  it('knows the seven countries a store can be in', () => {
    expect([...PHONE_COUNTRIES].toSorted()).toEqual(['20', '965', '966', '968', '971', '973', '974']);
  });

  it('refuses what only looked like a number: 1234567890 and 0000000 in Qatar', () => {
    for (const bad of ['1234567890', '0000000', '00000000', '12345678', '5000123', '500012345', 'abc', '', '+1 202 555 0100', '+966 5512 3456']) {
      expect(normalizeLocalPhone(bad, '974'), bad).toBeNull();
    }
  });

  it("writes Egypt's 01012345678 as +201012345678, not +01012345678", () => {
    for (const text of ['01012345678', '+20 101 234 5678', '0020 101 234 5678', '201012345678', '1012345678', '٠١٠١٢٣٤٥٦٧٨']) {
      expect(normalizeLocalPhone(text, '20'), text).toBe('+201012345678');
    }
    expect(normalizeLocalPhone('012345678', '20')).toBeNull();
  });

  it("reads each country's own local form and its international form as one number", () => {
    const table: readonly (readonly [string, readonly string[], string])[] = [
      ['974', ['5512 3456', '+974 5512-3456', '00974 55123456', '97455123456', '٥٥١٢٣٤٥٦'], '+97455123456'],
      ['966', ['0551234567', '551234567', '+966 55 123 4567', '966551234567'], '+966551234567'],
      ['971', ['0551234567', '55 123 4567', '+971551234567'], '+971551234567'],
      ['965', ['5000 1234', '+965 5000 1234', '96550001234'], '+96550001234'],
      ['973', ['3612 3456', '+973 3612 3456'], '+97336123456'],
      ['968', ['9123 4567', '+968 9123 4567'], '+96891234567'],
    ];
    for (const [code, forms, stored] of table) {
      for (const text of forms) expect(normalizeLocalPhone(text, code), `${code} ${text}`).toBe(stored);
    }
    // The same eight digits are a number in one country and not in another.
    expect(normalizeLocalPhone('5000 1234', '966')).toBeNull();
    expect(normalizeLocalPhone('12345678', '965')).toBeNull();
  });

  it('keeps a code with no rule on the plain "8 to 15 digits" reading', () => {
    expect(normalizeLocalPhone('+49 30 123456', '49')).toBe('+4930123456');
    expect(normalizeLocalPhone('12', '49')).toBeNull();
  });

  it('reads Arabic-Indic and Persian digits', () => {
    expect(asciiDigits('٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹')).toBe('01234567890123456789');
  });

  it("takes the store's country from its currency, for every currency a store can count in", () => {
    for (const currency of CURRENCY_CODES) expect(CURRENCY_CALLING_CODE[currency], currency).toBeTruthy();
    expect(normalizePhoneFor('5000 1234', 'KWD')).toBe('+96550001234');
    expect(normalizePhoneFor('050 001 2345', 'SAR')).toBe('+966500012345');
    expect(normalizePhoneFor('5000 1234', 'SAR')).toBeNull();
  });
});
