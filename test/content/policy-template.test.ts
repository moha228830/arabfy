// Audit round 5 (items 1 and 7): the template of a policy is text a shopper reads in a right-to-left page. A phone number
// or an e-mail inserted into Arabic text is wrapped in Unicode isolates, so «+966…» is not drawn as «966…+»; and an English
// policy of a store with no English name says «our store», not the Arabic name in the middle of an English sentence.
import { describe, expect, it } from 'vitest';
import { STORE_POLICY_KINDS, templateFor, type PolicyProfile } from '../../src/modules/policies/domain/store-policies.ts';

const LRI = '⁦';
const PDI = '⁩';
const PROFILE: PolicyProfile = { nameAr: 'متجر الأناقة', nameEn: 'Elegance', email: 'hello@shop.example', phone: '+966112345678', whatsapp: '+966501234567', primaryLocale: 'ar' };

describe('the contact lines of a template', () => {
  it.each(['ar', 'en'] as const)('wrap every phone number and e-mail in isolates (%s)', (language) => {
    for (const kind of STORE_POLICY_KINDS) {
      const text = language === 'ar' ? templateFor(kind, PROFILE).bodyAr : templateFor(kind, PROFILE).bodyEn;
      expect(text, kind).toContain(`${LRI}+966501234567${PDI}`);
      expect(text, kind).toContain(`${LRI}+966112345678${PDI}`);
      expect(text, kind).toContain(`${LRI}hello@shop.example${PDI}`);
    }
  });

  it('leaves out a contact the profile does not have, with no empty isolate', () => {
    const text = templateFor('contact', { ...PROFILE, email: null, phone: '', whatsapp: null }).bodyAr;
    expect(text).not.toContain(LRI);
    expect(text).not.toContain('الهاتف');
  });
});

describe('the name in an English policy', () => {
  const noEnglish: PolicyProfile = { ...PROFILE, nameEn: '  ' };

  it('is «our store» when the store has no English name, never the Arabic one', () => {
    for (const kind of STORE_POLICY_KINDS) {
      const english = templateFor(kind, noEnglish).bodyEn;
      expect(english, kind).toContain('our store');
      expect(english, kind).not.toContain('الأناقة');
    }
  });

  it('is the English name when there is one, and the Arabic policy still uses the Arabic name', () => {
    expect(templateFor('return', PROFILE).bodyEn).toContain('at Elegance');
    expect(templateFor('return', noEnglish).bodyAr).toContain('متجر الأناقة');
  });
});
