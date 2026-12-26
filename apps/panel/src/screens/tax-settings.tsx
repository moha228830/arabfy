// The store's tax settings (spec 18.8): registered or not, the tax number, the rate and what it applies to, and the seller's
// legal name and address. The server refuses what the law would (a number of the wrong shape); the form only shows its words.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { TaxSettings } from '../api/tax-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function TaxSettingsSection(): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<TaxSettings>(() => api.tax.settings(store.id), store.id);
  return <Loaded loader={loader}>{(settings) => <TaxSettingsForm settings={settings} onSaved={loader.set} />}</Loaded>;
}

function TaxSettingsForm({ settings, onSaved }: { readonly settings: TaxSettings; readonly onSaved: (settings: TaxSettings) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<TaxSettings>(settings);
  const action = useAction();
  const change = (patch: Partial<TaxSettings>): void => setForm((was) => ({ ...was, ...patch }));

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const { currency: _currency, supported: _supported, ...body } = form;
    const saved = await action.run(() => api.tax.saveSettings(store.id, body));
    if (saved === undefined) return;
    notify(tr('tax.settings.saved'));
    setForm(saved);
    onSaved(saved);
  }

  const country = form.country === 'SA' || form.country === 'EG' ? tr(form.country === 'SA' ? 'tax.country.SA' : 'tax.country.EG') : '—';
  return (
    <form className="card" aria-label={tr('tax.settings.title')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('tax.settings.title')}</h2>
      <p className="hint">{tr('tax.settings.hint')}</p>
      {settings.supported ? null : <p className="notice warn">{tr('tax.settings.unsupported')}</p>}
      <CheckField label={tr('tax.settings.registered')} checked={form.registered} disabled={!settings.supported} onChange={(registered) => change({ registered })} />
      {form.registered ? (
        <>
          <p>
            <strong>{tr('tax.settings.country')}:</strong> {country}
          </p>
          <div className="field-pair">
            <TextField label={tr('tax.settings.number')} value={form.taxNumber} onChange={(taxNumber) => change({ taxNumber })} dir="ltr" inputMode="numeric" hint={tr('tax.settings.number.hint')} maxLength={20} required />
            <TextField label={tr('tax.settings.rate')} value={form.rate} onChange={(rate) => change({ rate })} dir="ltr" inputMode="decimal" maxLength={8} required />
          </div>
          <CheckField label={tr('tax.settings.inclusive')} checked={form.pricesIncludeTax} onChange={(pricesIncludeTax) => change({ pricesIncludeTax })} />
          <CheckField label={tr('tax.settings.shipping')} checked={form.taxShipping} onChange={(taxShipping) => change({ taxShipping })} />
          <CheckField label={tr('tax.settings.codfee')} checked={form.taxCodFee} onChange={(taxCodFee) => change({ taxCodFee })} />
          <div className="field-pair">
            <TextField label={tr('tax.settings.nameAr')} value={form.sellerNameAr} onChange={(sellerNameAr) => change({ sellerNameAr })} dir="rtl" lang="ar" maxLength={300} required />
            <TextField label={tr('tax.settings.nameEn')} value={form.sellerNameEn} onChange={(sellerNameEn) => change({ sellerNameEn })} dir="ltr" lang="en" maxLength={300} />
          </div>
          <div className="field-pair">
            <TextField label={tr('tax.settings.addressAr')} value={form.sellerAddressAr} onChange={(sellerAddressAr) => change({ sellerAddressAr })} dir="rtl" lang="ar" maxLength={300} required />
            <TextField label={tr('tax.settings.addressEn')} value={form.sellerAddressEn} onChange={(sellerAddressEn) => change({ sellerAddressEn })} dir="ltr" lang="en" maxLength={300} />
          </div>
        </>
      ) : null}
      <p className="hint">{tr('tax.settings.frozen')}</p>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy || !settings.supported}>
        {tr('tax.settings.save')}
      </button>
    </form>
  );
}
