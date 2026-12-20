// The pure rules of the content module: field definitions, entry values, how a
// theme's text is read for the content it uses, and the form fields. No database.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { toApi, toStored } from '../../src/modules/content/domain/entry-values.ts';
import { breakingChanges, parseFieldDefs, type FieldDef } from '../../src/modules/content/domain/field-defs.ts';
import { HONEYPOT_FIELD, isHoneypotFilled, parseSubmission, windowStart } from '../../src/modules/content/domain/forms.ts';
import { referencesField, referencesType, versionsUsingField } from '../../src/modules/content/domain/theme-usage.ts';
import { CONTENT_MESSAGES } from '../../src/modules/content/http/messages.ts';
import { listFilesRecursive } from '../support/list-files.ts';

const def = (key: string, type: string, extra: object = {}) => ({ key, type, labelAr: key, labelEn: key, ...extra });

describe('field definitions', () => {
  it('default to optional and visible, and keep the item type of a list', () => {
    const [a, b] = parseFieldDefs([def('title', 'text'), def('tags', 'list', { itemType: 'url' })]);
    expect(a).toEqual({ key: 'title', type: 'text', labelAr: 'title', labelEn: 'title', required: false, hidden: false });
    expect(b).toMatchObject({ type: 'list', itemType: 'url' });
  });

  it('refuse a key that is not lowercase letters, digits and underscores, or that starts with a digit', () => {
    for (const key of ['Title', '1st', 'a-b', 'a b', '', 'x'.repeat(41), '__proto__']) {
      expect(() => parseFieldDefs([def(key, 'text')]), key).toThrow(expect.objectContaining({ code: 'content.fields_invalid' }));
    }
  });

  it('refuse a scalar with an item type and a list inside a list', () => {
    expect(() => parseFieldDefs([def('a', 'text', { itemType: 'text' })])).toThrow(expect.objectContaining({ details: { reason: 'item_type_on_scalar', key: 'a' } }));
    expect(() => parseFieldDefs([def('a', 'list', { itemType: 'list' })])).toThrow(expect.objectContaining({ details: { reason: 'nested_list', key: 'a' } }));
  });

  it('say which fields a new schema removes or retypes', () => {
    const before = parseFieldDefs([def('a', 'text'), def('b', 'number'), def('c', 'list', { itemType: 'text' }), def('d', 'text')]);
    const after = parseFieldDefs([def('a', 'text', { hidden: true }), def('b', 'text'), def('c', 'list', { itemType: 'url' })]);
    expect(breakingChanges(before, after)).toEqual([
      { key: 'b', change: 'type_changed' },
      { key: 'c', change: 'type_changed' },
      { key: 'd', change: 'removed' },
    ]);
  });
});

describe('entry values', () => {
  const defs: readonly FieldDef[] = parseFieldDefs([
    def('title', 'text', { required: true }),
    def('body', 'rich_text'),
    def('price', 'money'),
    def('links', 'list', { itemType: 'url' }),
    def('product', 'product_ref'),
    def('secret', 'text', { required: true, hidden: true }),
  ]);

  it('are stored tagged the way the storefront reads them, and come back plain', () => {
    const id = '0194a1b2-0000-7000-8000-000000000001';
    const stored = toStored(defs, { title: { ar: 'عنوان' }, price: '1500', links: ['https://a.example', 'http://b.example/x'], product: id });
    expect(stored).toEqual({
      title: { t: 'text', ar: 'عنوان', en: '' },
      price: { t: 'money', v: '1500' },
      links: { t: 'list', items: [{ t: 'url', v: 'https://a.example' }, { t: 'url', v: 'http://b.example/x' }] },
      product: { t: 'product', id },
    });
    expect(toApi(defs, stored)).toEqual({ title: { ar: 'عنوان', en: '' }, price: '1500', links: ['https://a.example', 'http://b.example/x'], product: id });
  });

  it('refuse money that is not whole minor units, a url that is not http(s), and a key the type lacks', () => {
    expect(() => toStored(defs, { title: { en: 'x' }, price: '14.99' })).toThrow(expect.objectContaining({ details: { field: 'price', reason: 'not_money' } }));
    expect(() => toStored(defs, { title: { en: 'x' }, price: 1500 })).toThrow(expect.objectContaining({ details: { field: 'price', reason: 'not_money' } }));
    expect(() => toStored(defs, { title: { en: 'x' }, links: ['ftp://a.example'] })).toThrow(expect.objectContaining({ details: { field: 'links', reason: 'not_a_url' } }));
    expect(() => toStored(defs, { title: { en: 'x' }, extra: 1 })).toThrow(expect.objectContaining({ code: 'content.field_unknown' }));
  });

  it('never let a key such as __proto__ become anything but data', () => {
    const input: Record<string, unknown> = JSON.parse('{"title":{"en":"x"},"__proto__":{"en":"y"}}');
    expect(() => toStored(defs, input)).toThrow(expect.objectContaining({ code: 'content.field_unknown' }));
    expect(Object.getPrototypeOf(toStored(defs, { title: { en: 'x' } }))).toBe(Object.prototype);
  });

  it('do not ask for a hidden field, and keep one that is given', () => {
    expect(toStored(defs, { title: { en: 'x' } })).toEqual({ title: { t: 'text', ar: '', en: 'x' } });
    expect(Object.keys(toStored(defs, { title: { en: 'x' }, secret: { en: 's' } }))).toEqual(['title', 'secret']);
  });

  it('leave out the value of a field the type no longer has', () => {
    expect(toApi(defs, { title: { t: 'text', ar: '', en: 'x' }, gone: { t: 'number', v: 1 } })).toEqual({ title: { ar: '', en: 'x' } });
  });
});

describe('what a theme reads of a type', () => {
  it('finds content.<type> in its spellings, and not a longer name', () => {
    for (const source of ['{{ content.branches }}', '{{ content . branches }}', "{{ content['branches'] }}", '{{ content["branches"] }}', '{% for b in content.branches %}']) {
      expect(referencesType(source, 'branches'), source).toBe(true);
    }
    for (const source of ['{{ content.branches_old }}', '{{ content.branch }}', '{{ mycontent.branches }}', '{{ section.branches }}', '{{ x.content.branches }}']) {
      expect(referencesType(source, 'branches'), source).toBe(false);
    }
  });

  it('counts a type picked by name at render time as read', () => {
    expect(referencesType('{% for e in content[section.settings.content_type] %}', 'anything')).toBe(true);
  });

  it('finds a field as a property, and not as a longer name', () => {
    expect(referencesField('{{ b.city }}', 'city')).toBe(true);
    expect(referencesField("{{ b['city'] }}", 'city')).toBe(true);
    expect(referencesField('{{ b.city_name }}', 'city')).toBe(false);
    expect(referencesField('{{ b.capacity }}', 'city')).toBe(false);
  });

  it('names a version once, whatever the number of its files that read the field', () => {
    const files = [
      { versionId: 'v1', versionStatus: 'published', path: 'a.liquid', content: '{% for b in content.branches %}{{ b.city }}{{ b.city }}{% endfor %}' },
      { versionId: 'v1', versionStatus: 'published', path: 'b.liquid', content: '{{ x.city }}' },
      { versionId: 'v2', versionStatus: 'superseded', path: 'a.liquid', content: '{{ b.city }}' },
      { versionId: 'v3', versionStatus: 'superseded', path: 'a.liquid', content: '{% for b in content.events %}{{ b.city }}{% endfor %}' },
    ];
    expect(versionsUsingField(files, 'branches', 'city')).toEqual([{ id: 'v1', status: 'published' }]);
  });
});

describe('form fields', () => {
  it('fills the decoy only for a program', () => {
    expect(isHoneypotFilled({ [HONEYPOT_FIELD]: 'x' })).toBe(true);
    expect(isHoneypotFilled({ [HONEYPOT_FIELD]: '  ' })).toBe(false);
    expect(isHoneypotFilled({})).toBe(false);
  });

  it('read the fields the engine knows and nothing else', () => {
    const s = parseSubmission('contact', { name: ' Huda ', email: 'h@x.test', body: 'hello', to: 'evil@x.test' });
    expect(s).toEqual({ kind: 'contact', name: 'Huda', email: 'h@x.test', phone: '', message: 'hello' });
    expect(Object.values(s)).not.toContain('evil@x.test');
  });

  it('start a fixed window at the same instant for every moment inside it', () => {
    const ten = 10 * 60 * 1000;
    const a = windowStart(new Date('2030-01-01T00:03:00Z'), ten);
    expect(a.toISOString()).toBe('2030-01-01T00:00:00.000Z');
    expect(windowStart(new Date('2030-01-01T00:09:59Z'), ten).getTime()).toBe(a.getTime());
    expect(windowStart(new Date('2030-01-01T00:10:00Z'), ten).getTime()).toBe(a.getTime() + ten);
  });
});

describe('the words of a refusal', () => {
  const ROOT = fileURLToPath(new URL('../../src/modules/content/', import.meta.url));
  // Raised for a state no request can reach: answered as a 500, so it never needs words.
  const INTERNAL = new Set(['content.unreadable_row']);

  it('every code the module raises has a sentence in both languages, and no sentence is for a code nothing raises', async () => {
    const found = new Set<string>();
    for (const file of (await listFilesRecursive(ROOT)).filter((f) => f.endsWith('.ts'))) {
      for (const match of readFileSync(file, 'utf8').matchAll(/new AppError\('[a-z_]+', *'([a-z_.]+)'/gu)) found.add(match[1] ?? '');
    }
    // Codes the kernel already has words for.
    const own = [...found].filter((c) => !INTERNAL.has(c) && c !== 'store.not_found').toSorted();
    expect(own.length).toBeGreaterThan(10);
    for (const code of own) {
      expect(CONTENT_MESSAGES.ar[code], `ar ${code}`).toBeTruthy();
      expect(CONTENT_MESSAGES.en[code], `en ${code}`).toBeTruthy();
    }
    expect(Object.keys(CONTENT_MESSAGES.ar).toSorted()).toEqual(own);
    expect(Object.keys(CONTENT_MESSAGES.en).toSorted()).toEqual(own);
  });
});
