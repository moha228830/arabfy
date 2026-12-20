// CNT-1, the panel half, drawn: the form comes from the API's description alone, every control has a
// label, and an error is tied to its control. Rendered to markup, so it runs without a browser; the
// browser test then drives the same form for real.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FormFields, type FormRefs } from '../../apps/panel/src/form/form-renderer.tsx';
import { emptyValues, type FormErrors, type FormValues } from '../../apps/panel/src/form/form-model.ts';
import type { FormDescription } from '../../apps/panel/src/api/schemas.ts';
import { BRANCH_FORM, UUID } from './form-fixtures.ts';

const REFS: FormRefs = {
  products: [{ value: UUID, label: 'تيشيرت' }],
  collections: [{ value: 'c1', label: 'وصل حديثًا' }],
  media: [{ id: 'm1', url: 'http://media.stores.localhost/s/m1.png', width: 10, height: 20, name: 'm1.png' }],
  entries: { branch: { found: true, total: 2, choices: [{ value: UUID, label: 'فرع جدة' }, { value: 'e2', label: 'فرع الرياض' }] } },
};

function draw(options: { lang?: 'ar' | 'en'; values?: FormValues; errors?: FormErrors; form?: FormDescription } = {}): string {
  const form = options.form ?? BRANCH_FORM;
  return renderToStaticMarkup(
    createElement(FormFields, { form, lang: options.lang ?? 'ar', values: options.values ?? emptyValues(form), errors: options.errors ?? {}, refs: REFS, onChange: () => undefined, idPrefix: 'f' }),
  );
}

const tags = (html: string, name: string): string[] => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, 'gu'))].map((m) => m[0]);
const attr = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`, 'iu').exec(tag)?.[1];

describe('the form, drawn from the description', () => {
  it('draws every field of the description in order, and no field the description left out', () => {
    const html = draw();
    const positions = BRANCH_FORM.fields.map((f) => html.indexOf(`data-field="${f.key}"`));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].toSorted((a, b) => a - b)).toEqual(positions);
    const fewer = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.slice(0, 2) };
    expect(draw({ form: fewer })).not.toContain('data-field="rooms"');
  });

  it('writes the label of the interface language', () => {
    expect(draw({ lang: 'ar' })).toContain('حقل city');
    expect(draw({ lang: 'ar' })).not.toContain('Field city');
    expect(draw({ lang: 'en' })).toContain('Field city');
    expect(draw({ lang: 'en' })).not.toContain('حقل city');
  });

  it('gives every control a label that points at it', () => {
    const html = draw();
    const labelled = new Set(tags(html, 'label').map((l) => attr(l, 'for')));
    const controls = [...tags(html, 'input'), ...tags(html, 'select'), ...tags(html, 'textarea')].filter((c) => attr(c, 'type') !== 'hidden');
    expect(controls.length).toBeGreaterThan(10);
    for (const control of controls) {
      const id = attr(control, 'id');
      expect(id, control).toBeDefined();
      expect(labelled.has(id), `no label for ${control}`).toBe(true);
    }
    const ids = controls.map((c) => attr(c, 'id'));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('groups the two languages of a text under one legend', () => {
    const html = draw();
    expect(html).toMatch(/<fieldset[^>]*data-field="city"[^>]*><legend[^>]*>حقل city/u);
  });

  it('marks a required field for a screen reader, and only that one', () => {
    const required = [...draw().matchAll(/aria-required="true"/gu)];
    expect(required.length).toBe(2); // the two languages of «city»
  });

  it('uses the control each widget needs', () => {
    const html = draw();
    expect(html).toContain('<textarea'); // rich_text
    expect(tags(html, 'input').some((i) => attr(i, 'type') === 'checkbox')).toBe(true);
    expect(tags(html, 'input').some((i) => attr(i, 'type') === 'date')).toBe(true);
    expect(tags(html, 'input').filter((i) => attr(i, 'inputmode') === 'decimal').length).toBe(2); // number and money
    expect(tags(html, 'input').some((i) => attr(i, 'type') === 'url' && attr(i, 'dir') === 'ltr')).toBe(true);
    expect(html).toContain('تيشيرت'); // the product picker lists the store's products
    expect(html).toContain('وصل حديثًا');
    expect(html).toContain('m1.png'); // the image picker lists the media library
  });

  it('draws the items of a list and a way to add and remove', () => {
    const values: FormValues = { ...emptyValues(BRANCH_FORM), phones: { kind: 'list', items: [{ kind: 'bilingual', ar: '050', en: '' }, { kind: 'bilingual', ar: '055', en: '' }] } };
    const html = draw({ values });
    expect(html).toContain('value="050"');
    expect(html).toContain('value="055"');
    expect([...html.matchAll(/data-action="remove-item"/gu)].length).toBe(2);
    expect(html).toContain('data-action="add-item"');
  });

  it('stops offering to add past the limit of the list', () => {
    const item = { kind: 'bilingual', ar: 'x', en: '' } as const;
    const html = draw({ values: { ...emptyValues(BRANCH_FORM), phones: { kind: 'list', items: [item, item, item] } } });
    expect(tags(html, 'button').find((b) => b.includes('add-item'))).toContain('disabled');
  });
});

describe('an error', () => {
  it('is tied to its control and announced', () => {
    const html = draw({ errors: { city: 'required', rooms: 'not_a_number' } });
    const ids = [...html.matchAll(/id="([^"]*-error)"/gu)].map((m) => m[1]);
    expect(ids.length).toBe(2);
    for (const id of ids) expect(html).toContain(`aria-describedby="${id}"`);
    expect(html).toMatch(/<p[^>]*role="alert"[^>]*>[^<]*\S[^<]*<\/p>/u);
    expect(html.match(/aria-invalid="true"/gu)?.length).toBeGreaterThanOrEqual(2);
  });

  it('is written in the interface language', () => {
    expect(draw({ lang: 'ar', errors: { rooms: 'not_a_number' } })).toMatch(/role="alert"[^>]*>[^<]*رقم/u);
    expect(draw({ lang: 'en', errors: { rooms: 'not_a_number' } })).toMatch(/role="alert"[^>]*>[^<]*number/u);
  });

  it('names the item of a list that is wrong', () => {
    const values: FormValues = { ...emptyValues(BRANCH_FORM), phones: { kind: 'list', items: [{ kind: 'bilingual', ar: 'x', en: '' }] } };
    expect(draw({ values, errors: { 'phones.0': 'too_long' } })).toContain('phones-0-error');
  });
});

describe('what a person typed', () => {
  it('is shown as text, never as markup', () => {
    const values: FormValues = { ...emptyValues(BRANCH_FORM), city: { kind: 'bilingual', ar: '"><script>alert(1)</script>', en: '' } };
    const html = draw({ values });
    expect(html).not.toContain('<script');
    expect(html).toContain('&lt;script&gt;');
  });

  it('leaves no style attribute and no inline handler, which the panel policy refuses', () => {
    const html = draw({ errors: { city: 'required' } });
    expect(html).not.toMatch(/\sstyle="/u);
    expect(html).not.toMatch(/\son[a-z]+="/u);
  });
});

/** The form drawn in Arabic with the entries of each type the fields point at. */
function withRefs(form: FormDescription, entries: FormRefs['entries'], values?: FormValues): string {
  return renderToStaticMarkup(createElement(FormFields, { form, lang: 'ar', values: values ?? emptyValues(form), errors: {}, refs: { ...REFS, entries }, onChange: () => undefined, idPrefix: 'f' }));
}

describe('the entry picker', () => {
  it('lists the entries of the type the field points at, in a list to choose from, and leaves no box to paste an id into', () => {
    const html = draw({ form: { ...BRANCH_FORM, fields: BRANCH_FORM.fields.filter((f) => f.key === 'twin') } });
    expect(tags(html, 'select')).toHaveLength(1);
    expect(html).toContain('فرع جدة');
    expect(html).toContain('فرع الرياض');
    expect(tags(html, 'input')).toHaveLength(0);
    expect(html).not.toContain('معرّف');
  });

  it('keeps an id it does not know as the chosen option, so saving the form does not lose it', () => {
    const form = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.filter((f) => f.key === 'twin') };
    const html = withRefs(form, REFS.entries, { twin: { kind: 'text', value: 'e-gone' } });
    expect(html).toMatch(/<option value="e-gone" selected="">e-gone<\/option>/u);
  });

  it('says how many are offered when the type holds more than the list shows', () => {
    const form = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.filter((f) => f.key === 'twin') };
    const html = withRefs(form, { branch: { found: true, total: 900, choices: [{ value: 'e1', label: 'أول' }] } });
    expect(html).toContain('900');
    expect(withRefs(form, REFS.entries)).not.toContain('class="hint"');
  });

  it('says so when the type it points at is gone, and draws nothing to choose from', () => {
    const form = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.filter((f) => f.key === 'twin') };
    const html = withRefs(form, { branch: { found: false, total: 0, choices: [] } });
    expect(html).toContain('branch');
    expect(html).toMatch(/class="hint"/u);
    expect(html).not.toContain('<option value="e');
  });

  it('says so when the field has no target type at all, which a definition made before the target was asked for has', () => {
    const old: FormDescription = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.filter((f) => f.key === 'twin').map((f) => ({ ...f, validation: { refersTo: 'entry' as const } })) };
    const html = withRefs(old, REFS.entries);
    expect(html).toMatch(/class="hint"/u);
    expect(tags(html, 'input')).toHaveLength(0);
  });

  it('draws each item of a list of entry references as the same picker', () => {
    const list: FormDescription = {
      handle: 'x',
      name: { ar: 'س', en: 'X' },
      fields: [{ key: 'friends', type: 'list', widget: 'list', label: { ar: 'أصدقاء', en: 'Friends' }, required: false, validation: { maxItems: 5 }, item: { type: 'entry_ref', widget: 'entry_picker', validation: { refersTo: 'entry', refType: 'branch' } } }],
    };
    const html = withRefs(list, REFS.entries, { friends: { kind: 'list', items: [{ kind: 'text', value: UUID }] } });
    expect(tags(html, 'select')).toHaveLength(1);
    expect(html).toMatch(new RegExp(`<option value="${UUID}" selected="">فرع جدة</option>`, 'u'));
  });

  it('is in the language of the interface for what it says', () => {
    const form = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.filter((f) => f.key === 'twin') };
    const gone = { branch: { found: false, total: 0, choices: [] } };
    const en = renderToStaticMarkup(createElement(FormFields, { form, lang: 'en', values: emptyValues(form), errors: {}, refs: { ...REFS, entries: gone }, onChange: () => undefined, idPrefix: 'f' }));
    expect(en).not.toMatch(/\p{Script=Arabic}/u);
    expect(en).toContain('branch');
  });
});
