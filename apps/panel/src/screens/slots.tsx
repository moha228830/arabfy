// The windows a shopper may choose (spec 18.7): for delivery, or for collecting from a pickup location. Each has a day, a time
// window and how many orders it holds; a full window is not offered, and one the merchant switches off is not either.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Location, Slot } from '../api/shipping-schemas.ts';
import { pick, type MessageKey } from '../lib/i18n.ts';
import { EMPTY_SLOTS, slotsBody, type SlotsForm } from '../lib/shipping-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function SlotsSection({ locations }: { readonly locations: readonly Location[] }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const loader = useLoad<readonly Slot[]>(() => api.shipping.slots(store.id), store.id);
  const action = useAction();
  const where = (slot: Slot): string => {
    const place = slot.locationId === null ? undefined : locations.find((l) => l.id === slot.locationId);
    return place === undefined ? tr('shp.slot.kind.delivery') : pick(lang, place.nameAr, place.nameEn);
  };

  async function toggle(slot: Slot): Promise<void> {
    const done = await action.run(async () => {
      await api.shipping.updateSlot(store.id, slot.id, { active: !slot.active });
      return true;
    });
    if (done !== undefined) loader.reload();
  }

  return (
    <section aria-labelledby="slots-title">
      <h2 id="slots-title" className="section-title">
        {tr('shp.slots.title')}
      </h2>
      <p className="hint">{tr('shp.slots.hint')}</p>
      <ErrorNotice error={action.error} />
      <Loaded loader={loader}>
        {(slots) =>
          slots.length === 0 ? (
            <p className="hint">{tr('shp.slots.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('shp.slots.table')}>
                <thead>
                  <tr>
                    <th scope="col">{tr('shp.slot.date')}</th>
                    <th scope="col">{tr('shp.slot.window')}</th>
                    <th scope="col">{tr('shp.slot.where')}</th>
                    <th scope="col">{tr('shp.slot.booked')}</th>
                    <th scope="col">{tr('shp.col.state')}</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {slots.map((slot) => (
                    <tr key={slot.id}>
                      <td dir="ltr">{slot.date}</td>
                      <td dir="ltr">{`${slot.starts.slice(0, 5)}-${slot.ends.slice(0, 5)}`}</td>
                      <td>{where(slot)}</td>
                      <td dir="ltr">{`${String(slot.booked)} / ${String(slot.capacity)}`}</td>
                      <td>
                        <span className={slot.active ? 'pill live' : 'pill'}>{tr(slot.active ? 'zones.active' : 'zones.inactive')}</span>
                      </td>
                      <td>
                        <button type="button" className="bordered" disabled={action.busy} onClick={() => void toggle(slot)}>
                          {tr(slot.active ? 'shp.slot.off' : 'shp.slot.on')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
      <SlotsForm locations={locations} onMade={loader.reload} />
    </section>
  );
}

function SlotsForm({ locations, onMade }: { readonly locations: readonly Location[]; readonly onMade: () => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<SlotsForm>(EMPTY_SLOTS);
  const [errors, setErrors] = useState<Readonly<Partial<Record<'date' | 'window' | 'capacity' | 'days' | 'location', MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<SlotsForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };
  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = slotsBody(form);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => api.shipping.createSlots(store.id, made.body));
    if (saved === undefined) return;
    notify(tr('shp.slots.made', { count: saved.length }));
    onMade();
  }

  return (
    <form className="card" aria-label={tr('shp.slots.new')} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr('shp.slots.new')}</h3>
      <SelectField label={tr('shp.slot.kind')} value={form.kind} onChange={(kind) => change({ kind: kind === 'pickup' ? 'pickup' : 'delivery' })}>
        <option value="delivery">{tr('shp.slot.kind.delivery')}</option>
        <option value="pickup">{tr('shp.slot.kind.pickup')}</option>
      </SelectField>
      {form.kind === 'pickup' ? (
        <SelectField label={tr('shp.slot.where')} value={form.locationId} onChange={(locationId) => change({ locationId })} error={say(errors.location)}>
          <option value="">{tr('shp.slot.choose')}</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {pick(lang, l.nameAr, l.nameEn)}
            </option>
          ))}
        </SelectField>
      ) : null}
      <div className="field-pair">
        <TextField label={tr('shp.slot.date')} value={form.date} onChange={(date) => change({ date })} type="date" dir="ltr" error={say(errors.date)} />
        <TextField label={tr('shp.slot.days')} value={form.days} onChange={(days) => change({ days })} dir="ltr" inputMode="numeric" hint={tr('shp.slot.days.hint')} error={say(errors.days)} />
      </div>
      <div className="field-pair">
        <TextField label={tr('shp.slot.starts')} value={form.starts} onChange={(starts) => change({ starts })} dir="ltr" placeholder="10:00" invalid={errors.window !== undefined} />
        <TextField label={tr('shp.slot.ends')} value={form.ends} onChange={(ends) => change({ ends })} dir="ltr" placeholder="12:00" error={say(errors.window)} />
        <TextField label={tr('shp.slot.capacity')} value={form.capacity} onChange={(capacity) => change({ capacity })} dir="ltr" inputMode="numeric" error={say(errors.capacity)} />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('shp.slots.create')}
      </button>
    </form>
  );
}
