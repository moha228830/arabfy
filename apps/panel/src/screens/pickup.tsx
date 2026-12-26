// Pickup from the store (spec 18.7): the locations a shopper may collect an order from, each with its opening hours. A window
// to collect in is made on the slots screen part below, inside these hours.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Location } from '../api/shipping-schemas.ts';
import { pick, type MessageKey } from '../lib/i18n.ts';
import { EMPTY_LOCATION, daysOf, locationBody, type DayHours, type LocationForm } from '../lib/shipping-forms.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { SlotsSection } from './slots.tsx';

export function PickupSection(): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const loader = useLoad<readonly Location[]>(() => api.shipping.locations(store.id), store.id);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const action = useAction();
  const confirm = useConfirm();

  async function remove(location: Location): Promise<void> {
    if (!(await confirm.ask(tr('shp.pickup.delete.confirm')))) return;
    const done = await action.run(async () => {
      await api.shipping.removeLocation(store.id, location.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('shp.pickup.deleted'));
    loader.reload();
  }

  return (
    <>
      <section aria-labelledby="pickup-title">
        {confirm.dialog}
        <h2 id="pickup-title" className="section-title">
          {tr('shp.pickup.title')}
        </h2>
        <p className="hint">{tr('shp.pickup.hint')}</p>
        <ErrorNotice error={action.error} />
        <Loaded loader={loader}>
          {(locations) => (
            <>
              {locations.length === 0 ? (
                <p className="hint">{tr('shp.pickup.empty')}</p>
              ) : (
                <div className="table-wrap">
                  <table aria-label={tr('shp.pickup.table')}>
                    <thead>
                      <tr>
                        <th scope="col">{tr('shp.col.name')}</th>
                        <th scope="col">{tr('shp.pickup.address')}</th>
                        <th scope="col">{tr('shp.pickup.hours')}</th>
                        <th scope="col">{tr('shp.col.state')}</th>
                        <th scope="col" />
                      </tr>
                    </thead>
                    <tbody>
                      {locations.map((location) => (
                        <tr key={location.id}>
                          <td>{pick(lang, location.nameAr, location.nameEn)}</td>
                          <td>{location.address}</td>
                          <td dir="ltr">{hoursText(location, lang)}</td>
                          <td>
                            <span className={location.active ? 'pill live' : 'pill'}>{tr(location.active ? 'zones.active' : 'zones.inactive')}</span>
                          </td>
                          <td>
                            <div className="row">
                              <button type="button" className="bordered" aria-pressed={location.id === chosen} onClick={() => setChosen(location.id === chosen ? undefined : location.id)}>
                                {tr('zones.choose')}
                              </button>
                              <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(location)}>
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
              {locations.map((location) => (location.id === chosen ? <LocationEditor key={location.id} location={location} onSaved={() => { setChosen(undefined); loader.reload(); }} /> : null))}
            </>
          )}
        </Loaded>
        <LocationEditor location={undefined} onSaved={loader.reload} />
      </section>
      <SlotsSection locations={loader.load.state === 'ready' ? loader.load.data : []} />
    </>
  );
}

function hoursText(location: Location, lang: 'ar' | 'en'): string {
  const names = new Intl.DateTimeFormat(lang, { weekday: 'short', timeZone: 'UTC' });
  return location.hours.map((h) => `${names.format(new Date(Date.UTC(2023, 0, 1 + h.weekday)))} ${h.opens.slice(0, 5)}-${h.closes.slice(0, 5)}`).join(' · ');
}

function formOf(location: Location | undefined): LocationForm {
  return location === undefined ? EMPTY_LOCATION : { nameAr: location.nameAr, nameEn: location.nameEn, address: location.address, phone: location.phone, active: location.active, days: daysOf(location.hours) };
}

function LocationEditor({ location, onSaved }: { readonly location: Location | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<LocationForm>(() => formOf(location));
  const [errors, setErrors] = useState<Readonly<Partial<Record<'name' | 'hours', MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<LocationForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };
  const setDay = (weekday: number, patch: Partial<DayHours>): void => change({ days: form.days.map((d, i) => (i === weekday ? { ...d, ...patch } : d)) });
  const names = new Intl.DateTimeFormat(lang, { weekday: 'long', timeZone: 'UTC' });

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = locationBody(form);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => (location === undefined ? api.shipping.createLocation(store.id, made.body) : api.shipping.updateLocation(store.id, location.id, made.body)));
    if (saved === undefined) return;
    notify(tr(location === undefined ? 'shp.pickup.created' : 'shp.pickup.saved'));
    if (location === undefined) setForm(EMPTY_LOCATION);
    onSaved();
  }

  return (
    <form className="card" aria-label={tr(location === undefined ? 'shp.pickup.new' : 'shp.pickup.edit')} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr(location === undefined ? 'shp.pickup.new' : 'shp.pickup.edit')}</h3>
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
        <TextField label={tr('shp.pickup.address')} value={form.address} onChange={(address) => change({ address })} />
        <TextField label={tr('shp.pickup.phone')} value={form.phone} onChange={(phone) => change({ phone })} dir="ltr" />
      </div>
      <fieldset className="hours">
        <legend>{tr('shp.pickup.hours')}</legend>
        <p className="hint">{tr('shp.pickup.hours.hint')}</p>
        {form.days.map((day, weekday) => {
          const dayName = names.format(new Date(Date.UTC(2023, 0, 1 + weekday)));
          return (
            // eslint-disable-next-line react/no-array-index-key -- the weekday is the identity
            <div className="field-pair" key={weekday} role="group" aria-label={dayName}>
              <CheckField label={dayName} checked={day.open} onChange={(open) => setDay(weekday, { open })} />
              {day.open ? (
                <>
                  <TextField label={tr('shp.pickup.opens')} value={day.opens} onChange={(opens) => setDay(weekday, { opens })} dir="ltr" placeholder="09:00" />
                  <TextField label={tr('shp.pickup.closes')} value={day.closes} onChange={(closes) => setDay(weekday, { closes })} dir="ltr" placeholder="17:00" />
                </>
              ) : null}
            </div>
          );
        })}
        {errors.hours === undefined ? null : (
          <p className="field-error" role="alert">
            {tr(errors.hours)}
          </p>
        )}
      </fieldset>
      <CheckField label={tr('zones.active.field')} checked={form.active} onChange={(active) => change({ active })} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(location === undefined ? 'shp.pickup.create' : 'zones.save')}
      </button>
    </form>
  );
}
