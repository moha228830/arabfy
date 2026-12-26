// The shipping of one delivery zone (spec 18.7): its delivery methods with their fees or bands, and the areas it reaches. The zone's
// own fee (the zones table above) is its default method; the methods here are the ones a shopper may choose besides it.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Area, Method } from '../api/shipping-schemas.ts';
import { pick, type MessageKey } from '../lib/i18n.ts';
import { digitsOf, formatMinor, minorToMajor } from '../lib/money.ts';
import { EMPTY_METHOD, methodBody, type MethodForm } from '../lib/shipping-forms.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function ZoneShipping({ zoneId }: { readonly zoneId: string }): ReactElement {
  return (
    <>
      <ZoneMethods zoneId={zoneId} />
      <ZoneAreas zoneId={zoneId} />
    </>
  );
}

function bandsText(method: Method, currency: string, lang: 'ar' | 'en'): string {
  if (method.kind === 'fixed') return formatMinor(method.feeMinor ?? '0', currency, lang);
  return method.bands.map((b) => `${b.upTo === null ? '∞' : method.kind === 'weight' ? `${b.upTo} g` : formatMinor(b.upTo, currency, lang)} → ${formatMinor(b.feeMinor, currency, lang)}`).join(' · ');
}

function ZoneMethods({ zoneId }: { readonly zoneId: string }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const loader = useLoad<readonly Method[]>(() => api.shipping.methods(store.id, zoneId), `${store.id}|${zoneId}`);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const action = useAction();
  const confirm = useConfirm();

  async function remove(method: Method): Promise<void> {
    if (!(await confirm.ask(tr('shp.method.delete.confirm')))) return;
    const done = await action.run(async () => {
      await api.shipping.removeMethod(store.id, zoneId, method.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('shp.method.deleted'));
    loader.reload();
  }

  return (
    <section className="card" aria-label={tr('shp.methods.title')}>
      {confirm.dialog}
      <h3>{tr('shp.methods.title')}</h3>
      <p className="hint">{tr('shp.methods.hint')}</p>
      <ErrorNotice error={action.error} />
      <Loaded loader={loader}>
        {(methods) => (
          <>
            {methods.length === 0 ? (
              <p className="hint">{tr('shp.methods.empty')}</p>
            ) : (
              <div className="table-wrap">
                <table aria-label={tr('shp.methods.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('shp.col.name')}</th>
                      <th scope="col">{tr('shp.col.kind')}</th>
                      <th scope="col">{tr('shp.col.fee')}</th>
                      <th scope="col">{tr('shp.col.state')}</th>
                      <th scope="col" />
                    </tr>
                  </thead>
                  <tbody>
                    {methods.map((method) => (
                      <tr key={method.id}>
                        <td>{pick(lang, method.nameAr, method.nameEn)}</td>
                        <td>{tr(`shp.kind.${method.kind === 'weight' || method.kind === 'value' ? method.kind : 'fixed'}`)}</td>
                        <td dir="ltr">{bandsText(method, store.currency, lang)}</td>
                        <td>
                          <span className={method.active ? 'pill live' : 'pill'}>{tr(method.active ? 'zones.active' : 'zones.inactive')}</span>
                        </td>
                        <td>
                          <div className="row">
                            <button type="button" className="bordered" aria-pressed={method.id === chosen} onClick={() => setChosen(method.id === chosen ? undefined : method.id)}>
                              {tr('zones.choose')}
                            </button>
                            <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(method)}>
                              {tr('zones.delete')}
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {methods.map((method) => (method.id === chosen ? <MethodEditor key={method.id} zoneId={zoneId} method={method} onSaved={() => { setChosen(undefined); loader.reload(); }} /> : null))}
          </>
        )}
      </Loaded>
      <MethodEditor zoneId={zoneId} method={undefined} onSaved={loader.reload} />
    </section>
  );
}

function formOf(method: Method | undefined, digits: number): MethodForm {
  if (method === undefined) return EMPTY_METHOD;
  const kind = method.kind === 'weight' || method.kind === 'value' ? method.kind : 'fixed';
  const limit = (text: string): string => (kind === 'weight' ? text : minorToMajor(text, digits));
  return {
    nameAr: method.nameAr,
    nameEn: method.nameEn,
    kind,
    fee: method.feeMinor === null ? '' : minorToMajor(method.feeMinor, digits),
    freeThreshold: method.freeThresholdMinor === null ? '' : minorToMajor(method.freeThresholdMinor, digits),
    bands: method.bands.length === 0 ? EMPTY_METHOD.bands : method.bands.map((b) => ({ upTo: b.upTo === null ? '' : limit(b.upTo), fee: minorToMajor(b.feeMinor, digits) })),
    active: method.active,
  };
}

type FieldErrors = Readonly<Partial<Record<'name' | 'fee' | 'freeThreshold' | 'bands', MessageKey>>>;

function MethodEditor({ zoneId, method, onSaved }: { readonly zoneId: string; readonly method: Method | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<MethodForm>(() => formOf(method, digitsOf(store.currency)));
  const [errors, setErrors] = useState<FieldErrors>({});
  const action = useAction();
  const change = (patch: Partial<MethodForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };
  const setBand = (index: number, patch: Partial<MethodForm['bands'][number]>): void => change({ bands: form.bands.map((b, i) => (i === index ? { ...b, ...patch } : b)) });

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = methodBody(form, store.currency);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => (method === undefined ? api.shipping.createMethod(store.id, zoneId, made.body) : api.shipping.updateMethod(store.id, zoneId, method.id, made.body)));
    if (saved === undefined) return;
    notify(tr(method === undefined ? 'shp.method.created' : 'shp.method.saved'));
    if (method === undefined) setForm(EMPTY_METHOD);
    onSaved();
  }

  const gaps = { currency: store.currency };
  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));
  const limitHint = form.kind === 'weight' ? tr('shp.band.weight.hint') : tr('shp.band.value.hint', gaps);
  return (
    <form className="card" aria-label={tr(method === undefined ? 'shp.method.new' : 'shp.method.edit')} onSubmit={(event) => void submit(event)} noValidate>
      <h4>{tr(method === undefined ? 'shp.method.new' : 'shp.method.edit')}</h4>
      <div className="field-pair">
        <TextField label={tr('zones.name.ar')} value={form.nameAr} onChange={(nameAr) => change({ nameAr })} lang="ar" dir="rtl" invalid={errors.name !== undefined} />
        <TextField label={tr('zones.name.en')} value={form.nameEn} onChange={(nameEn) => change({ nameEn })} lang="en" dir="ltr" invalid={errors.name !== undefined} />
      </div>
      {errors.name === undefined ? null : (
        <p className="field-error" role="alert">
          {tr(errors.name)}
        </p>
      )}
      <SelectField label={tr('shp.col.kind')} value={form.kind} onChange={(kind) => change({ kind: kind === 'weight' || kind === 'value' ? kind : 'fixed' })}>
        <option value="fixed">{tr('shp.kind.fixed')}</option>
        <option value="weight">{tr('shp.kind.weight')}</option>
        <option value="value">{tr('shp.kind.value')}</option>
      </SelectField>
      {form.kind === 'fixed' ? (
        <div className="field-pair">
          <TextField label={tr('zones.fee')} value={form.fee} onChange={(fee) => change({ fee })} dir="ltr" inputMode="decimal" hint={tr('money.hint', gaps)} error={say(errors.fee)} required />
          <TextField label={tr('zones.free')} value={form.freeThreshold} onChange={(freeThreshold) => change({ freeThreshold })} dir="ltr" inputMode="decimal" hint={tr('zones.free.hint')} error={say(errors.freeThreshold)} />
        </div>
      ) : (
        <fieldset className="bands">
          <legend>{tr('shp.bands')}</legend>
          <p className="hint">{limitHint}</p>
          {form.bands.map((band, index) => (
            // eslint-disable-next-line react/no-array-index-key -- rows have no identity of their own
            <div className="field-pair" key={index} role="group" aria-label={tr('shp.band.n', { n: index + 1 })}>
              <TextField label={tr('shp.band.upTo')} value={band.upTo} onChange={(upTo) => setBand(index, { upTo })} dir="ltr" inputMode="decimal" placeholder={index === form.bands.length - 1 ? tr('shp.band.open') : ''} />
              <TextField label={tr('shp.band.fee')} value={band.fee} onChange={(fee) => setBand(index, { fee })} dir="ltr" inputMode="decimal" />
              <button type="button" className="bordered" disabled={form.bands.length === 1} onClick={() => change({ bands: form.bands.filter((_, i) => i !== index) })}>
                {tr('shp.band.remove')}
              </button>
            </div>
          ))}
          {errors.bands === undefined ? null : (
            <p className="field-error" role="alert">
              {tr(errors.bands)}
            </p>
          )}
          <button type="button" className="bordered" onClick={() => change({ bands: [...form.bands, { upTo: '', fee: '' }] })}>
            {tr('shp.band.add')}
          </button>
        </fieldset>
      )}
      <CheckField label={tr('zones.active.field')} checked={form.active} onChange={(active) => change({ active })} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(method === undefined ? 'shp.method.create' : 'zones.save')}
      </button>
    </form>
  );
}

function ZoneAreas({ zoneId }: { readonly zoneId: string }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const loader = useLoad<readonly Area[]>(() => api.shipping.areas(store.id, zoneId), `${store.id}|${zoneId}`);
  const [country, setCountry] = useState('');
  const [region, setRegion] = useState('');
  const [city, setCity] = useState('');
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const action = useAction();

  async function add(event: FormEvent): Promise<void> {
    event.preventDefault();
    const code = country.trim().toUpperCase();
    if (!/^[A-Z]{2}$/u.test(code)) {
      setProblem('shp.err.country');
      return;
    }
    const made = await action.run(() => api.shipping.addArea(store.id, zoneId, { country: code, ...(region.trim() === '' ? {} : { region: region.trim() }), ...(city.trim() === '' ? {} : { city: city.trim() }) }));
    if (made === undefined) return;
    notify(tr('shp.area.added'));
    setRegion('');
    setCity('');
    loader.reload();
  }

  async function remove(area: Area): Promise<void> {
    const done = await action.run(async () => {
      await api.shipping.removeArea(store.id, zoneId, area.id);
      return true;
    });
    if (done !== undefined) loader.reload();
  }

  return (
    <section className="card" aria-label={tr('shp.areas.title')}>
      <h3>{tr('shp.areas.title')}</h3>
      <p className="hint">{tr('shp.areas.hint')}</p>
      <Loaded loader={loader}>
        {(areas) =>
          areas.length === 0 ? (
            <p className="hint">{tr('shp.areas.empty')}</p>
          ) : (
            <ul className="chips" aria-label={tr('shp.areas.title')}>
              {areas.map((area) => (
                <li key={area.id}>
                  <span dir="auto">{[area.country, area.region, area.city].filter((part) => part !== '').join(' / ')}</span>{' '}
                  <button type="button" className="bordered" disabled={action.busy} aria-label={tr('shp.area.remove', { name: [area.country, area.region, area.city].filter((part) => part !== '').join(' / ') })} onClick={() => void remove(area)}>
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>
      <form aria-label={tr('shp.area.new')} onSubmit={(event) => void add(event)} noValidate>
        <div className="field-pair">
          <TextField label={tr('shp.area.country')} value={country} onChange={(value) => { setCountry(value); setProblem(undefined); }} dir="ltr" maxLength={2} hint={tr('shp.area.country.hint')} error={problem === undefined ? undefined : tr(problem)} />
          <TextField label={tr('shp.area.region')} value={region} onChange={setRegion} />
          <TextField label={tr('shp.area.city')} value={city} onChange={setCity} />
        </div>
        <ErrorNotice error={action.error} />
        <button type="submit" className="primary" disabled={action.busy}>
          {tr('shp.area.add')}
        </button>
      </form>
    </section>
  );
}
