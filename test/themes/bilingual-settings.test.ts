// EDT-15 (spec 11.4.1): a text setting holds one string for both languages (the old form) or `{ar?, en?}`.
// The renderer gives a page the value of its own language; a language with nothing typed is blank, so the
// theme's `| default:` shows its translated line, and never the other language's words.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import { isLocalizedText, textFor } from '../../src/modules/themes/domain/localized-text.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);
let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 2, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

const SCHEMA = JSON.stringify({
  name: 'S',
  settings: [
    { type: 'text', id: 'heading', label: 'H' },
    { type: 'textarea', id: 'body', label: 'B' },
    { type: 'richtext', id: 'rich', label: 'R' },
    { type: 'url', id: 'link', label: 'L' },
  ],
  blocks: [{ type: 'item', settings: [{ type: 'text', id: 'q', label: 'Q' }] }],
});
const LIQUID =
  "[{{ section.settings.heading | default: 'DEFAULT' }}][{{ section.settings.body }}][{{ section.settings.rich }}][{{ section.settings.link }}]" +
  "{% for b in section.blocks %}<{{ b.settings.q | default: 'NOQ' }}>{% endfor %}<{{ settings.tagline | default: 'NOTAG' }}>";

function files(settings: object, blockQ?: unknown, tagline?: unknown): Record<string, string> {
  const blocks = blockQ === undefined ? {} : { b1: { type: 'item', settings: { q: blockQ } } };
  return themeFiles({
    'templates/index.json': JSON.stringify({ sections: { main: { type: 'main', settings, blocks } }, order: ['main'] }),
    'sections/main.liquid': `${LIQUID}{% schema %}${SCHEMA}{% endschema %}`,
    'config/settings_schema.json': JSON.stringify([{ name: 'T', settings: [{ type: 'text', id: 'tagline', label: 'T' }] }]),
    'config/settings_data.json': JSON.stringify({ current: tagline === undefined ? {} : { tagline } }),
  });
}

async function html(theme: Record<string, string>, locale: Locale): Promise<string> {
  const result = await pool.render(renderRequest(theme, { locale }));
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

describe('EDT-15: the value of a text setting for the page language', () => {
  it('shows the Arabic value on the Arabic page and the English value on the English page', async () => {
    const theme = files({ heading: { ar: 'مرحبا بكم', en: 'Welcome' }, body: { ar: 'نص', en: 'Body' }, rich: { ar: 'غني', en: 'rich' } });
    const ar = await html(theme, 'ar');
    const en = await html(theme, 'en');
    expect(ar).toContain('[مرحبا بكم][نص][غني]');
    expect(en).toContain('[Welcome][Body][rich]');
    expect(ar).not.toContain('Welcome');
    expect(en).not.toContain('مرحبا بكم');
  });

  it('leaves a language with nothing typed blank, so the theme default shows, never the other language', async () => {
    const theme = files({ heading: { ar: 'مرحبا بكم' } });
    expect(await html(theme, 'ar')).toContain('[مرحبا بكم]');
    const en = await html(theme, 'en');
    expect(en).toContain('[DEFAULT]');
    expect(en).not.toContain('مرحبا');
    expect(await html(files({ heading: { ar: 'مرحبا', en: '' } }), 'en')).toContain('[DEFAULT]');
  });

  it('still renders a plain string as it is in both languages', async () => {
    const theme = files({ heading: 'Same words' });
    expect(await html(theme, 'ar')).toContain('[Same words]');
    expect(await html(theme, 'en')).toContain('[Same words]');
  });

  it('resolves block settings and theme settings the same way', async () => {
    const theme = files({}, { ar: 'سؤال', en: 'Question' }, { ar: 'شعار', en: 'Tagline' });
    expect(await html(theme, 'ar')).toContain('<سؤال><شعار>');
    expect(await html(theme, 'en')).toContain('<Question><Tagline>');
    const half = files({}, { en: 'Question' }, { en: 'Tagline' });
    expect(await html(half, 'ar')).toContain('<NOQ><NOTAG>');
  });

  it('takes a per-language default from the schema', async () => {
    const schema = JSON.stringify({ name: 'S', settings: [{ type: 'text', id: 'heading', label: 'H', default: { ar: 'أهلا', en: 'Hello' } }] });
    const theme = themeFiles({ 'sections/main.liquid': `{{ section.settings.heading }}{% schema %}${schema}{% endschema %}` });
    expect(await html(theme, 'ar')).toContain('أهلا');
    expect(await html(theme, 'en')).toContain('Hello');
  });
});

describe('the per-language form', () => {
  it('is only {ar?, en?} of strings', () => {
    expect(isLocalizedText({ ar: 'a', en: 'b' })).toBe(true);
    expect(isLocalizedText({ ar: 'a' })).toBe(true);
    expect(isLocalizedText({})).toBe(true);
    expect(isLocalizedText({ ar: 1 })).toBe(false);
    expect(isLocalizedText({ ar: 'a', fr: 'b' })).toBe(false);
    expect(isLocalizedText('a')).toBe(false);
    expect(isLocalizedText(['a'])).toBe(false);
    expect(isLocalizedText(null)).toBe(false);
  });
  it('picks the language, blank when absent, and leaves anything else alone', () => {
    expect(textFor({ ar: 'a', en: 'b' }, 'en')).toBe('b');
    expect(textFor({ ar: 'a' }, 'en')).toBe('');
    expect(textFor('plain', 'ar')).toBe('plain');
    expect(textFor(7, 'ar')).toBe(7);
  });
});
