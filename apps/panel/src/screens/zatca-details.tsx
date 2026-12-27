// The unit's details (spec 18.9): the environment and what the certificate request and every invoice file carry about the seller.
// They are free until the certificate is requested; after that the server refuses a change, and the form says so.
import { useState, type FormEvent, type ReactElement } from 'react';
import { EXEMPTION_CODES, ENVIRONMENTS, ID_SCHEMES, type UnitDetails, type UnitView } from '../api/einvoice-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const EMPTY: UnitDetails = {
  environment: 'sandbox', unitName: '', branch: '', industry: '', shortAddress: '', street: '', buildingNumber: '', district: '', city: '', postalCode: '', idScheme: 'CRN', idNumber: '', exemptionCode: 'VATEX-SA-29',
};

export function ZatcaDetailsForm({ view, onSaved }: { readonly view: UnitView; readonly onSaved: (view: UnitView) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const unit = view.unit;
  const [form, setForm] = useState<UnitDetails>(unit === null ? { ...EMPTY, branch: view.seller.nameEn, industry: '' } : unit);
  const action = useAction();
  const locked = unit !== null && unit.state !== 'draft';
  const change = (patch: Partial<UnitDetails>): void => setForm((was) => ({ ...was, ...patch }));
  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const saved = await action.run(() => api.einvoice.saveDetails(store.id, form));
    if (saved === undefined) return;
    notify(tr('zatca.details.saved'));
    onSaved(saved);
  }
  const text = (key: keyof UnitDetails, label: Parameters<typeof tr>[0], extra: { readonly hint?: Parameters<typeof tr>[0]; readonly ltr?: boolean; readonly numeric?: boolean; readonly max?: number } = {}): ReactElement => (
    <TextField label={tr(label)} value={form[key]} onChange={(value) => change({ [key]: value })} disabled={locked} required hint={extra.hint === undefined ? undefined : tr(extra.hint)} dir={extra.ltr === true ? 'ltr' : undefined} inputMode={extra.numeric === true ? 'numeric' : undefined} maxLength={extra.max ?? 100} />
  );
  return (
    <form className="card" aria-label={tr('zatca.step.details')} onSubmit={(event) => void submit(event)} noValidate>
      <p className="hint">{locked ? tr('zatca.details.locked') : tr('zatca.details.hint')}</p>
      <SelectField label={tr('zatca.field.environment')} value={form.environment} onChange={(value) => change({ environment: ENVIRONMENTS.find((e) => e === value) ?? 'sandbox' })}>
        {ENVIRONMENTS.map((e) => (
          <option key={e} value={e} disabled={locked}>
            {tr(`zatca.env.${e}`)}
          </option>
        ))}
      </SelectField>
      <div className="field-pair">
        {text('unitName', 'zatca.field.unitName')}
        {text('branch', 'zatca.field.branch')}
      </div>
      {text('industry', 'zatca.field.industry')}
      <div className="field-pair">
        {text('shortAddress', 'zatca.field.shortAddress', { hint: 'zatca.field.shortAddress.hint', ltr: true, max: 20 })}
        {text('street', 'zatca.field.street', { max: 150 })}
      </div>
      <div className="field-pair">
        {text('buildingNumber', 'zatca.field.buildingNumber', { hint: 'zatca.field.buildingNumber.hint', ltr: true, numeric: true, max: 4 })}
        {text('district', 'zatca.field.district')}
      </div>
      <div className="field-pair">
        {text('city', 'zatca.field.city')}
        {text('postalCode', 'zatca.field.postalCode', { hint: 'zatca.field.postalCode.hint', ltr: true, numeric: true, max: 5 })}
      </div>
      <div className="field-pair">
        <SelectField label={tr('zatca.field.idScheme')} value={form.idScheme} onChange={(value) => change({ idScheme: ID_SCHEMES.find((s) => s === value) ?? 'CRN' })}>
          {ID_SCHEMES.map((s) => (
            <option key={s} value={s} disabled={locked}>
              {tr(`zatca.scheme.${s}`)}
            </option>
          ))}
        </SelectField>
        {text('idNumber', 'zatca.field.idNumber', { ltr: true, max: 30 })}
      </div>
      <SelectField label={tr('zatca.field.exemptionCode')} value={form.exemptionCode} onChange={(value) => change({ exemptionCode: EXEMPTION_CODES.find((c) => c === value) ?? 'VATEX-SA-29' })}>
        {EXEMPTION_CODES.map((c) => (
          <option key={c} value={c} disabled={locked}>
            {tr(`zatca.exempt.${c}`)}
          </option>
        ))}
      </SelectField>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy || locked}>
        {tr('zatca.details.save')}
      </button>
    </form>
  );
}
