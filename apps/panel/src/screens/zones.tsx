// Delivery zones and the cash-on-delivery fee (spec 10.1). A store with no active zone takes no orders, so the
// merchant is told so in plain words until one exists. Fees are typed in the store's currency and travel as
// minor-unit text; the number of active zones comes from the server with the checkout settings.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { CheckoutSettings, Zone } from '../api/sales-schemas.ts';
import { pick, type MessageKey } from '../lib/i18n.ts';
import { digitsOf, formatMinor, minorToMajor } from '../lib/money.ts';
import { cursorPages } from '../lib/paging.ts';
import { codBody, zoneBody, type ZoneForm } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const PAGE = 100;

/** The warning of a store that cannot take an order: shown while the server counts no active zone. */
export function ZonesNotice({ activeZones }: { readonly activeZones: number }): ReactElement | null {
  const { tr } = usePanel();
  if (activeZones > 0) return null;
  return (
    <p className="notice error" role="alert">
      {tr('zones.none')}
    </p>
  );
}

export function ZonesSection(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const settings = useLoad<CheckoutSettings>(() => api.checkout.get(store.id), store.id);
  const [pages, setPages] = useState(1);
  const zones = useLoad(() => cursorPages(pages, (cursor) => api.zones.list(store.id, { limit: PAGE, ...(cursor === undefined ? {} : { cursor }) })), `${store.id}|${String(pages)}`);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const changed = (): void => {
    settings.reload();
    zones.reload();
  };
  return (
    <>
      <section aria-labelledby="zones-title">
        <h2 id="zones-title" className="section-title">
          {tr('zones.title')}
        </h2>
        {settings.load.state === 'ready' ? <ZonesNotice activeZones={settings.load.data.activeZones} /> : null}
        <Loaded loader={zones}>
          {(list) => (
            <>
              {list.items.length === 0 ? <Empty title={tr('zones.empty')} /> : <ZoneTable zones={list.items} chosen={chosen} onChoose={setChosen} onDeleted={changed} />}
              {list.more ? (
                <button type="button" className="bordered" onClick={() => setPages((n) => n + 1)}>
                  {tr('products.more')}
                </button>
              ) : null}
              {list.items.map((zone) => (zone.id === chosen ? <ZoneEditor key={zone.id} zone={zone} onSaved={() => { setChosen(undefined); changed(); }} /> : null))}
            </>
          )}
        </Loaded>
        <ZoneEditor zone={undefined} onSaved={changed} />
      </section>
      <Loaded loader={settings}>{(current) => <CodFee key={`${current.codFeeEnabled ? 'on' : 'off'}|${current.codFeeMinor}`} settings={current} onSaved={settings.set} />}</Loaded>
    </>
  );
}

function ZoneTable({ zones, chosen, onChoose, onDeleted }: { readonly zones: readonly Zone[]; readonly chosen: string | undefined; readonly onChoose: (id: string | undefined) => void; readonly onDeleted: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();

  async function remove(zone: Zone): Promise<void> {
    if (!(await confirm.ask(tr('zones.delete.confirm')))) return;
    const done = await action.run(async () => {
      await api.zones.remove(store.id, zone.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('zones.deleted'));
    onDeleted();
  }

  return (
    <>
      {confirm.dialog}
      <ErrorNotice error={action.error} />
      <div className="table-wrap">
        <table aria-label={tr('zones.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('zones.col.name')}</th>
              <th scope="col">{tr('zones.col.fee')}</th>
              <th scope="col">{tr('zones.col.free')}</th>
              <th scope="col">{tr('zones.col.state')}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {zones.map((zone) => (
              <tr key={zone.id}>
                <td>{pick(lang, zone.nameAr, zone.nameEn)}</td>
                <td dir="ltr">{formatMinor(zone.feeMinor, store.currency, lang)}</td>
                <td dir="ltr">{zone.freeThresholdMinor === null ? '—' : formatMinor(zone.freeThresholdMinor, store.currency, lang)}</td>
                <td>
                  <span className={zone.active ? 'pill live' : 'pill'}>{tr(zone.active ? 'zones.active' : 'zones.inactive')}</span>
                </td>
                <td>
                  <div className="row">
                    <button type="button" className="bordered" aria-pressed={zone.id === chosen} onClick={() => onChoose(zone.id === chosen ? undefined : zone.id)}>
                      {tr('zones.choose')}
                    </button>
                    <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(zone)}>
                      {tr('zones.delete')}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

const formOf = (zone: Zone | undefined, digits: number): ZoneForm =>
  zone === undefined
    ? { nameAr: '', nameEn: '', fee: '', freeThreshold: '', active: true }
    : { nameAr: zone.nameAr, nameEn: zone.nameEn, fee: minorToMajor(zone.feeMinor, digits), freeThreshold: zone.freeThresholdMinor === null ? '' : minorToMajor(zone.freeThresholdMinor, digits), active: zone.active };

/** One form for a new zone and for changing one: the same fields, the same checks. */
function ZoneEditor({ zone, onSaved }: { readonly zone: Zone | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<ZoneForm>(() => formOf(zone, digitsOf(store.currency)));
  const [errors, setErrors] = useState<Readonly<Partial<Record<'name' | 'fee' | 'freeThreshold', MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<ZoneForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = zoneBody(form, store.currency);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => (zone === undefined ? api.zones.create(store.id, made.body) : api.zones.update(store.id, zone.id, made.body)));
    if (saved === undefined) return;
    notify(tr(zone === undefined ? 'zones.created' : 'zones.saved'));
    if (zone === undefined) setForm(formOf(undefined, digitsOf(store.currency)));
    onSaved();
  }

  const gaps = { currency: store.currency };
  return (
    <form className="card" aria-label={tr(zone === undefined ? 'zones.new' : 'zones.edit')} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr(zone === undefined ? 'zones.new' : 'zones.edit')}</h3>
      <div className="field-pair">
        <TextField label={tr('zones.name.ar')} value={form.nameAr} onChange={(nameAr) => change({ nameAr })} lang="ar" dir="rtl" invalid={errors.name !== undefined} />
        <TextField label={tr('zones.name.en')} value={form.nameEn} onChange={(nameEn) => change({ nameEn })} lang="en" dir="ltr" invalid={errors.name !== undefined} />
      </div>
      {errors.name === undefined ? null : (
        <p className="field-error" role="alert">
          {tr(errors.name)}
        </p>
      )}
      <div className="field-pair">
        <TextField label={tr('zones.fee')} value={form.fee} onChange={(fee) => change({ fee })} dir="ltr" inputMode="decimal" hint={tr('money.hint', gaps)} error={errors.fee === undefined ? undefined : tr(errors.fee)} required />
        <TextField label={tr('zones.free')} value={form.freeThreshold} onChange={(freeThreshold) => change({ freeThreshold })} dir="ltr" inputMode="decimal" hint={tr('zones.free.hint')} error={errors.freeThreshold === undefined ? undefined : tr(errors.freeThreshold)} />
      </div>
      <CheckField label={tr('zones.active.field')} checked={form.active} onChange={(active) => change({ active })} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(zone === undefined ? 'zones.create' : 'zones.save')}
      </button>
    </form>
  );
}

function CodFee({ settings, onSaved }: { readonly settings: CheckoutSettings; readonly onSaved: (settings: CheckoutSettings) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [enabled, setEnabled] = useState(settings.codFeeEnabled);
  const [fee, setFee] = useState(minorToMajor(settings.codFeeMinor, digitsOf(store.currency)));
  const [error, setError] = useState<MessageKey | undefined>(undefined);
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = codBody({ enabled, fee }, store.currency);
    if (!made.ok) {
      setError(made.errors.fee);
      return;
    }
    const saved = await action.run(() => api.checkout.save(store.id, made.body));
    if (saved === undefined) return;
    notify(tr('cod.saved'));
    onSaved(saved);
  }

  return (
    <form className="card" aria-label={tr('cod.title')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('cod.title')}</h2>
      <CheckField label={tr('cod.enabled')} checked={enabled} onChange={(checked) => { setEnabled(checked); setError(undefined); }} />
      <TextField label={tr('cod.fee')} value={fee} onChange={(value) => { setFee(value); setError(undefined); }} dir="ltr" inputMode="decimal" hint={tr('money.hint', { currency: store.currency })} error={error === undefined ? undefined : tr(error)} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('cod.save')}
      </button>
    </form>
  );
}
