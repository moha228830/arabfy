// The conditions of a smart collection (spec 18.5): match all or any of up to ten rules on a tag, the brand, a price, the
// stock or a custom field. The products follow the rules by themselves; this form only says what the rules are.
import type { ReactElement } from 'react';
import type { FieldDef } from '../api/catalog-schemas.ts';
import type { RuleDraft } from '../lib/catalog-forms.ts';
import { pick } from '../lib/i18n.ts';
import { SelectField, TextField } from '../ui/fields.tsx';
import { usePanel } from '../ui/context.tsx';

export const MAX_RULES = 10;
export const NEW_RULE: RuleDraft = { kind: 'tag', value: '', def: '' };

export function SmartRules({ match, rules, defs, currency, onMatch, onRules }: {
  readonly match: 'all' | 'any';
  readonly rules: readonly RuleDraft[];
  readonly defs: readonly FieldDef[];
  readonly currency: string;
  readonly onMatch: (match: 'all' | 'any') => void;
  readonly onRules: (rules: readonly RuleDraft[]) => void;
}): ReactElement {
  const { lang, tr } = usePanel();
  const edit = (index: number, patch: Partial<RuleDraft>): void => onRules(rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  return (
    <fieldset className="field-set">
      <legend>{tr('smart.title')}</legend>
      <p className="hint">{tr('smart.members')}</p>
      <SelectField label={tr('smart.match')} value={match} onChange={(value) => onMatch(value === 'any' ? 'any' : 'all')}>
        <option value="all">{tr('smart.match.all')}</option>
        <option value="any">{tr('smart.match.any')}</option>
      </SelectField>
      {rules.map((rule, index) => (
        <div className="field-pair" key={`rule-${String(index)}`}>
          <SelectField label={tr('smart.rule.field', { n: index + 1 })} value={rule.kind} onChange={(kind) => edit(index, { kind, value: kind === 'in_stock' ? 'yes' : '', def: kind === 'custom' ? (defs[0]?.id ?? '') : '' })}>
            {(['tag', 'brand', 'price_gte', 'price_lte', 'in_stock', 'custom'] as const).map((kind) => (
              <option key={kind} value={kind}>
                {tr(`smart.field.${kind}`)}
              </option>
            ))}
          </SelectField>
          {rule.kind === 'custom' ? (
            <SelectField label={tr('smart.custom.def', { n: index + 1 })} value={rule.def} onChange={(def) => edit(index, { def })}>
              {defs.map((d) => (
                <option key={d.id} value={d.id}>
                  {pick(lang, d.nameAr, d.nameEn)}
                </option>
              ))}
            </SelectField>
          ) : null}
          {rule.kind === 'in_stock' ? (
            <SelectField label={tr('smart.rule.value', { n: index + 1 })} value={rule.value} onChange={(value) => edit(index, { value })}>
              <option value="yes">{tr('smart.in_stock.yes')}</option>
              <option value="no">{tr('smart.in_stock.no')}</option>
            </SelectField>
          ) : (
            <TextField label={tr('smart.rule.value', { n: index + 1 })} value={rule.value} onChange={(value) => edit(index, { value })} dir={rule.kind.startsWith('price') ? 'ltr' : undefined} hint={rule.kind.startsWith('price') ? `${tr('smart.price.hint')} (${currency})` : undefined} />
          )}
          <button type="button" className="bordered danger" onClick={() => onRules(rules.filter((_, i) => i !== index))}>
            {tr('smart.rule.remove', { n: index + 1 })}
          </button>
        </div>
      ))}
      {rules.length >= MAX_RULES ? null : (
        <button type="button" className="bordered" onClick={() => onRules([...rules, NEW_RULE])}>
          {tr('smart.rule.add')}
        </button>
      )}
    </fieldset>
  );
}
