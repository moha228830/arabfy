// UI-18: what the m22 catalog forms turn typed text into. Each rule alone, before any screen draws it.
import { describe, expect, it } from 'vitest';
import { checkGroups, choicesText, draftOfGroup, draftOfRule, isoOf, localInput, parseChoices, ruleOf, tagsOf, wholeOf, type GroupDraft } from '../../apps/panel/src/lib/catalog-forms.ts';

const group = (over: Partial<GroupDraft> = {}): GroupDraft => ({
  id: null,
  nameAr: 'الحجم',
  nameEn: 'Size',
  min: '1',
  max: '1',
  options: [{ id: null, nameAr: 'وسط', nameEn: 'Medium', price: '0' }, { id: null, nameAr: 'كبير', nameEn: 'Large', price: '2.5' }],
  ...over,
});

describe('times', () => {
  it('turns what a time box holds into an instant with its offset, and back', () => {
    const iso = isoOf('2027-03-01T10:30');
    expect(iso).toMatch(/^2027-03-01T\d{2}:\d{2}:00\.000Z$|^2027-02-28T\d{2}:\d{2}:00\.000Z$/u);
    expect(localInput(iso ?? null)).toBe('2027-03-01T10:30');
  });

  it('says null for an empty box and undefined for a bad one', () => {
    expect(isoOf('')).toBeNull();
    expect(isoOf('  ')).toBeNull();
    expect(isoOf('tomorrow')).toBeUndefined();
    expect(isoOf('2027-13-45T99:99')).toBeUndefined();
    expect(localInput(null)).toBe('');
    expect(localInput('nonsense')).toBe('');
  });
});

describe('tags and whole numbers', () => {
  it('splits tags on a comma of either script, trims, and drops the empty', () => {
    expect(tagsOf('sale, new arrival ،هدية,, ')).toEqual(['sale', 'new arrival', 'هدية']);
    expect(tagsOf('')).toEqual([]);
  });

  it('reads a whole number of at least one, Arabic digits included, and refuses the rest', () => {
    expect(wholeOf('250')).toBe(250);
    expect(wholeOf('٢٥٠')).toBe(250);
    for (const bad of ['0', '-3', '1.5', 'abc', '', '12345678']) expect(wholeOf(bad), bad).toBeUndefined();
  });
});

describe('add-on groups', () => {
  it('sends the price of an option as minor units and keeps the ids it was given', () => {
    const checked = checkGroups([group({ id: 'g1', options: [{ id: 'o1', nameAr: 'وسط', nameEn: 'Medium', price: '' }, { id: null, nameAr: 'كبير', nameEn: 'Large', price: '2.5' }] })], 2);
    expect(checked).toEqual({
      ok: true,
      groups: [{ id: 'g1', nameAr: 'الحجم', nameEn: 'Size', minChoices: 1, maxChoices: 1, options: [{ id: 'o1', nameAr: 'وسط', nameEn: 'Medium', priceDeltaMinor: '0' }, { id: null, nameAr: 'كبير', nameEn: 'Large', priceDeltaMinor: '250' }] }],
    });
  });

  it('counts a price in the digits of the currency', () => {
    expect(checkGroups([group()], 3)).toMatchObject({ ok: true, groups: [{ options: [{ priceDeltaMinor: '0' }, { priceDeltaMinor: '2500' }] }] });
  });

  it('refuses a price that is not one, and a group that cannot be satisfied', () => {
    expect(checkGroups([group({ options: [{ id: null, nameAr: 'أ', nameEn: 'A', price: '1,5' }] })], 2)).toEqual({ ok: false, why: 'price' });
    expect(checkGroups([group({ options: [{ id: null, nameAr: 'أ', nameEn: 'A', price: '-1' }] })], 2)).toEqual({ ok: false, why: 'price' });
    for (const bad of [group({ min: '2', max: '1' }), group({ min: '0', max: '0' }), group({ max: '3' }), group({ min: 'x' }), group({ options: [] })]) {
      expect(checkGroups([bad], 2), JSON.stringify([bad.min, bad.max, bad.options.length])).toEqual({ ok: false, why: 'choices' });
    }
  });

  it('shows a stored group in major units', () => {
    const draft = draftOfGroup({ id: 'g', nameAr: 'أ', nameEn: 'A', minChoices: 0, maxChoices: 2, required: false, options: [{ id: 'o', nameAr: 'ب', nameEn: 'B', priceDeltaMinor: '1250' }] }, 2);
    expect(draft).toMatchObject({ id: 'g', min: '0', max: '2', options: [{ id: 'o', price: '12.50' }] });
  });
});

describe('choices of a custom field', () => {
  it('reads value=arabic=english per line, and a missing label stands for the value', () => {
    expect(parseChoices('red=أحمر=Red\ngreen=أخضر\n\nblue')).toEqual([
      { value: 'red', ar: 'أحمر', en: 'Red' },
      { value: 'green', ar: 'أخضر', en: 'أخضر' },
      { value: 'blue', ar: 'blue', en: 'blue' },
    ]);
    expect(parseChoices('=x=y')).toBeUndefined();
  });

  it('writes them back the way they are read', () => {
    const choices = [{ value: 'red', ar: 'أحمر', en: 'Red' }];
    expect(parseChoices(choicesText(choices))).toEqual(choices);
  });
});

describe('smart collection rules', () => {
  const never = (): string | undefined => undefined;
  const type = (kind: string) => (): string | undefined => kind;

  it('makes the rule the server takes from each draft, a price in minor units', () => {
    expect(ruleOf({ kind: 'tag', value: ' sale ', def: '' }, 2, never)).toEqual({ field: 'tag', value: 'sale' });
    expect(ruleOf({ kind: 'brand', value: 'Acme', def: '' }, 2, never)).toEqual({ field: 'brand', value: 'Acme' });
    expect(ruleOf({ kind: 'price_gte', value: '10.5', def: '' }, 2, never)).toEqual({ field: 'price', op: 'gte', value: '1050' });
    expect(ruleOf({ kind: 'price_lte', value: '99', def: '' }, 3, never)).toEqual({ field: 'price', op: 'lte', value: '99000' });
    expect(ruleOf({ kind: 'in_stock', value: 'no', def: '' }, 2, never)).toEqual({ field: 'in_stock', value: false });
    expect(ruleOf({ kind: 'in_stock', value: 'yes', def: '' }, 2, never)).toEqual({ field: 'in_stock', value: true });
  });

  it('types the value of a custom field by the field', () => {
    expect(ruleOf({ kind: 'custom', value: 'true', def: 'd1' }, 2, type('boolean'))).toEqual({ field: 'custom', def: 'd1', op: 'eq', value: true });
    expect(ruleOf({ kind: 'custom', value: '12.5', def: 'd1' }, 2, type('number'))).toEqual({ field: 'custom', def: 'd1', op: 'eq', value: 12.5 });
    expect(ruleOf({ kind: 'custom', value: 'woody', def: 'd1' }, 2, type('choice'))).toEqual({ field: 'custom', def: 'd1', op: 'eq', value: 'woody' });
  });

  it('refuses a rule that is not complete', () => {
    for (const draft of [{ kind: 'tag', value: ' ', def: '' }, { kind: 'price_gte', value: 'abc', def: '' }, { kind: 'custom', value: '', def: 'd1' }, { kind: 'custom', value: 'x', def: 'gone' }, { kind: 'colour', value: 'x', def: '' }]) {
      expect(ruleOf(draft, 2, (def) => (def === 'd1' ? 'text' : undefined)), JSON.stringify(draft)).toBeUndefined();
    }
    expect(ruleOf({ kind: 'custom', value: 'abc', def: 'd1' }, 2, type('number'))).toBeUndefined();
  });

  it('shows a stored rule as a draft, and the draft makes the same rule again', () => {
    const rules = [{ field: 'price', op: 'lte', value: '5000' }, { field: 'tag', value: 'sale' }, { field: 'in_stock', value: false }, { field: 'brand', value: 'Acme' }];
    for (const rule of rules) {
      const draft = draftOfRule(rule, 2);
      expect(ruleOf(draft, 2, never), JSON.stringify(rule)).toEqual(rule);
    }
  });
});
