// CNT-1, the panel half: a type's fields become a form, and what the form holds becomes the values
// the API takes. The form is drawn from the description alone (spec 9.4: no code per type).
import { describe, expect, it } from 'vitest';
import { emptyValues, initialValues, toPayload, validateForm, type FormValues } from '../../apps/panel/src/form/form-model.ts';
import { BRANCH_FORM, UUID } from './form-fixtures.ts';

const CTX = { digits: 2 };

function filled(): FormValues {
  return {
    ...emptyValues(BRANCH_FORM),
    city: { kind: 'bilingual', ar: 'جدة', en: 'Jeddah' },
    about: { kind: 'bilingual', ar: '', en: '' },
    rooms: { kind: 'text', value: '٣' },
    fee: { kind: 'text', value: '12.5' },
    open: { kind: 'bool', value: true },
    since: { kind: 'text', value: '2024-02-29' },
    site: { kind: 'text', value: 'https://example.com/a' },
    photo: { kind: 'image', src: 'http://media.stores.localhost/s/m.png', altAr: 'واجهة', altEn: '', width: 640, height: 480 },
    star: { kind: 'text', value: UUID },
    shelf: { kind: 'text', value: '' },
    twin: { kind: 'text', value: '' },
    phones: { kind: 'list', items: [{ kind: 'bilingual', ar: '0500000000', en: '' }] },
  };
}

const items = (n: number) => Array.from({ length: n }, () => ({ kind: 'bilingual', ar: 'x', en: '' }) as const);

describe('emptyValues', () => {
  it('has a value for every field, of the kind its widget needs', () => {
    const empty = emptyValues(BRANCH_FORM);
    expect(Object.keys(empty)).toEqual(BRANCH_FORM.fields.map((f) => f.key));
    expect(empty['city']).toEqual({ kind: 'bilingual', ar: '', en: '' });
    expect(empty['open']).toEqual({ kind: 'bool', value: false });
    expect(empty['rooms']).toEqual({ kind: 'text', value: '' });
    expect(empty['photo']).toMatchObject({ kind: 'image', src: '' });
    expect(empty['phones']).toEqual({ kind: 'list', items: [] });
  });
});

describe('toPayload', () => {
  it('writes each value in the shape the API reads', () => {
    expect(toPayload(BRANCH_FORM, filled(), CTX)).toEqual({
      city: { ar: 'جدة', en: 'Jeddah' },
      rooms: 3,
      fee: '1250',
      open: true,
      since: '2024-02-29',
      site: 'https://example.com/a',
      photo: { src: 'http://media.stores.localhost/s/m.png', altAr: 'واجهة', altEn: '', width: 640, height: 480 },
      star: UUID,
      phones: [{ ar: '0500000000', en: '' }],
    });
  });

  it('leaves an empty optional field out, and keeps a checkbox that is off', () => {
    const payload = toPayload(BRANCH_FORM, emptyValues(BRANCH_FORM), CTX);
    expect(payload).toEqual({ city: { ar: '', en: '' }, open: false });
  });

  it('turns a price into the smallest unit of the store currency', () => {
    expect(toPayload(BRANCH_FORM, { ...filled(), fee: { kind: 'text', value: '1.5' } }, { digits: 3 })['fee']).toBe('1500');
  });
});

describe('initialValues', () => {
  it('reads an entry back into the form, prices in the unit a person types', () => {
    const payload = toPayload(BRANCH_FORM, filled(), CTX);
    const again = initialValues(BRANCH_FORM, payload, CTX);
    expect(again['fee']).toEqual({ kind: 'text', value: '12.50' });
    expect(again['city']).toEqual({ kind: 'bilingual', ar: 'جدة', en: 'Jeddah' });
    expect(again['rooms']).toEqual({ kind: 'text', value: '3' });
    expect(again['open']).toEqual({ kind: 'bool', value: true });
    expect(toPayload(BRANCH_FORM, again, CTX)).toEqual(payload);
  });

  it('does not trust what is stored: a value of the wrong shape becomes an empty field, not a crash', () => {
    const again = initialValues(BRANCH_FORM, { city: 5, rooms: { a: 1 }, open: 'yes', phones: 'x', photo: 3, fee: 12 }, CTX);
    expect(again).toEqual(emptyValues(BRANCH_FORM));
  });

  it('is the empty form for a new entry', () => {
    expect(initialValues(BRANCH_FORM, undefined, CTX)).toEqual(emptyValues(BRANCH_FORM));
  });
});

describe('validateForm', () => {
  it('passes a filled form', () => {
    expect(validateForm(BRANCH_FORM, filled(), CTX)).toEqual({});
  });

  it('asks for a required field, in either language of a bilingual one', () => {
    expect(validateForm(BRANCH_FORM, emptyValues(BRANCH_FORM), CTX)).toEqual({ city: 'required' });
    const onlyEnglish = { ...emptyValues(BRANCH_FORM), city: { kind: 'bilingual', ar: '', en: 'Jeddah' } } as const;
    expect(validateForm(BRANCH_FORM, onlyEnglish, CTX)).toEqual({});
  });

  it('refuses what a field type cannot hold, one code per field', () => {
    const bad: FormValues = {
      ...filled(),
      rooms: { kind: 'text', value: 'three' },
      fee: { kind: 'text', value: '1.234' },
      since: { kind: 'text', value: '2023-02-29' },
      site: { kind: 'text', value: 'javascript:alert(1)' },
      star: { kind: 'text', value: 'not-an-id' },
    };
    expect(validateForm(BRANCH_FORM, bad, CTX)).toEqual({ rooms: 'not_a_number', fee: 'not_money', since: 'not_a_date', site: 'not_a_url', star: 'not_an_id' });
  });

  it('refuses a text longer than the description says, in each language', () => {
    const long = { ...filled(), city: { kind: 'bilingual', ar: 'ا'.repeat(501), en: '' } } as const;
    expect(validateForm(BRANCH_FORM, long, CTX)).toEqual({ city: 'too_long' });
  });

  it('checks a list by its item type and by its size, naming the item', () => {
    expect(validateForm(BRANCH_FORM, { ...filled(), phones: { kind: 'list', items: items(4) } }, CTX)).toEqual({ phones: 'too_many_items' });
    const long = { kind: 'list', items: [{ kind: 'bilingual', ar: 'ا'.repeat(501), en: '' }] } as const;
    expect(validateForm(BRANCH_FORM, { ...filled(), phones: long }, CTX)).toEqual({ 'phones.0': 'too_long' });
  });

  it('asks for a required image', () => {
    const form = { ...BRANCH_FORM, fields: BRANCH_FORM.fields.map((f) => (f.key === 'photo' ? { ...f, required: true } : f)) };
    const none: FormValues = { ...filled(), photo: { kind: 'image', src: '', altAr: '', altEn: '', width: 0, height: 0 } };
    expect(validateForm(form, none, CTX)).toEqual({ photo: 'required' });
  });

  it('does not write an image nobody chose', () => {
    const none: FormValues = { ...filled(), photo: { kind: 'image', src: '', altAr: 'x', altEn: '', width: 0, height: 0 } };
    expect(validateForm(BRANCH_FORM, none, CTX)).toEqual({});
    expect(toPayload(BRANCH_FORM, none, CTX)).not.toHaveProperty('photo');
  });
});
