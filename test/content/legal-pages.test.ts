// Spec 14, "policy pages": the platform's terms, privacy policy and acceptable use
// are fixed texts that we review, served at stable addresses in both languages,
// never written by the AI. The privacy policy says that merchant content goes to
// model and image providers.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_KINDS, LEGAL_LANGUAGES, legalPath } from '../../src/modules/policies/index.ts';
import { createPoliciesKit, PLATFORM_HOST, type PoliciesKit } from './policies-kit.ts';

let kit: PoliciesKit;

beforeAll(async () => {
  kit = await createPoliciesKit();
});

afterAll(async () => {
  await kit.close();
});

describe('the platform policy pages', () => {
  it.each(LEGAL_KINDS.flatMap((kind) => LEGAL_LANGUAGES.map((lang) => [kind, lang] as const)))('%s is served in %s at a stable address', async (kind, lang) => {
    const reply = await kit.get(kit.platform, PLATFORM_HOST, legalPath(kind, lang));
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toContain('text/html');
    expect(reply.body).toContain(`<html lang="${lang}" dir="${lang === 'ar' ? 'rtl' : 'ltr'}">`);
    expect(reply.body).toContain('<h1>');
    expect(reply.headers['content-security-policy']).toContain("default-src 'none'");
    expect(reply.headers['x-content-type-options']).toBe('nosniff');
  });

  it('the addresses are the ones documented', () => {
    expect(legalPath('terms', 'ar')).toBe('/legal/ar/terms');
    expect(legalPath('privacy', 'en')).toBe('/legal/en/privacy');
    expect(legalPath('acceptable-use', 'ar')).toBe('/legal/ar/acceptable-use');
  });

  it('the Arabic text is Arabic and the English text is English', async () => {
    const ar = await kit.get(kit.platform, PLATFORM_HOST, '/legal/ar/terms');
    const en = await kit.get(kit.platform, PLATFORM_HOST, '/legal/en/terms');
    expect(ar.body).toContain('شروط الاستخدام');
    expect(en.body).toContain('Terms of Service');
    expect(en.body).not.toContain('شروط الاستخدام</h1>');
  });

  it('the privacy policy says merchant content is sent to model and image providers, in both languages', async () => {
    const ar = await kit.get(kit.platform, PLATFORM_HOST, '/legal/ar/privacy');
    const en = await kit.get(kit.platform, PLATFORM_HOST, '/legal/en/privacy');
    expect(ar.body).toContain('محتوى التاجر');
    expect(ar.body).toContain('مزوّدي النماذج والصور');
    expect(en.body).toMatch(/merchant&#39;s content[^<]*sent to[^<]*model and image providers/u);
  });

  it('/legal/<kind> follows ?lang= and then Accept-Language, and Arabic is the default', async () => {
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/privacy?lang=en')).body).toContain('lang="en"');
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/privacy', { 'accept-language': 'en-US,en;q=0.9' })).body).toContain('lang="en"');
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/privacy')).body).toContain('lang="ar"');
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/privacy?lang=zz')).body).toContain('lang="ar"');
  });

  it('each page links to its other language', async () => {
    const reply = await kit.get(kit.platform, PLATFORM_HOST, '/legal/ar/acceptable-use');
    expect(reply.body).toContain('href="/legal/en/acceptable-use"');
  });

  it('the link to the other language is named by that language, so the English page carries no Arabic title', async () => {
    const en = await kit.get(kit.platform, PLATFORM_HOST, '/legal/en/terms');
    const ar = await kit.get(kit.platform, PLATFORM_HOST, '/legal/ar/terms');
    expect(en.body).toContain('العربية');
    expect(en.body).not.toContain('شروط الاستخدام');
    expect(ar.body).toContain('English');
  });

  it('an unknown policy, an unknown language or a store host is a 404', async () => {
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/ar/nothing')).status).toBe(404);
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/fr/terms')).status).toBe(404);
    expect((await kit.get(kit.platform, PLATFORM_HOST, '/legal/%3Cscript%3E')).status).toBe(404);
    expect((await kit.get(kit.platform, 'shop.stores.localhost', '/legal/ar/terms')).status).toBe(404);
  });

  it('nothing in a request reaches the page', async () => {
    const reply = await kit.get(kit.platform, PLATFORM_HOST, '/legal/en/terms?lang=en&x=%3Cscript%3Ealert(1)%3C/script%3E');
    expect(reply.body).not.toContain('alert(1)');
    expect(reply.body).not.toContain('<script');
  });
});
