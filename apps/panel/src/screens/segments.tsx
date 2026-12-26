// The segments of customers (spec 18.6): the rules the merchant wrote, how many customers each holds now, and the
// form that makes or changes one. A segment is a saved question about the orders, never a list kept by hand.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Segment } from '../api/customers-api.ts';
import type { MessageKey } from '../lib/i18n.ts';
import { EMPTY_SEGMENT, formOfSegment, segmentBody, type SegmentField, type SegmentForm } from '../lib/segment-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

export function SegmentsSection({ segments, onChanged }: { readonly segments: readonly Segment[]; readonly onChanged: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [chosen, setChosen] = useState<string | undefined>(undefined);

  async function remove(segment: Segment): Promise<void> {
    if (!(await confirm.ask(tr('segments.delete.confirm')))) return;
    const done = await action.run(async () => {
      await api.segments.remove(store.id, segment.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('segments.deleted'));
    onChanged();
  }

  return (
    <section aria-labelledby="segments-title">
      {confirm.dialog}
      <h2 id="segments-title" className="section-title">
        {tr('segments.title')}
      </h2>
      <p className="hint">{tr('segments.hint')}</p>
      <ErrorNotice error={action.error} />
      {segments.length === 0 ? (
        <Empty title={tr('segments.empty')} />
      ) : (
        <div className="table-wrap">
          <table aria-label={tr('segments.table')}>
            <thead>
              <tr>
                <th scope="col">{tr('segments.col.name')}</th>
                <th scope="col">{tr('segments.col.members')}</th>
                <th scope="col" />
              </tr>
            </thead>
            <tbody>
              {segments.map((segment) => (
                <tr key={segment.id}>
                  <td>{segment.name}</td>
                  <td>{segment.members}</td>
                  <td>
                    <div className="row">
                      <button type="button" className="bordered" aria-pressed={segment.id === chosen} onClick={() => setChosen(segment.id === chosen ? undefined : segment.id)}>
                        {tr('segments.choose')}
                      </button>
                      <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(segment)}>
                        {tr('segments.delete')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {segments.map((segment) =>
        segment.id === chosen ? (
          <SegmentEditor key={segment.id} segment={segment} onSaved={() => { setChosen(undefined); onChanged(); }} />
        ) : null,
      )}
      <SegmentEditor segment={undefined} onSaved={onChanged} />
    </section>
  );
}

function SegmentEditor({ segment, onSaved }: { readonly segment: Segment | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [form, setForm] = useState<SegmentForm>(() => (segment === undefined ? EMPTY_SEGMENT : formOfSegment(segment.name, segment.rules, store.currency)));
  const [errors, setErrors] = useState<Readonly<Partial<Record<SegmentField, MessageKey>>>>({});
  const action = useAction();
  const change = (patch: Partial<SegmentForm>): void => {
    setForm((was) => ({ ...was, ...patch }));
    setErrors({});
  };
  const say = (field: SegmentField): string | undefined => {
    const key = errors[field];
    return key === undefined ? undefined : tr(key);
  };

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = segmentBody(form, store.currency);
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const saved = await action.run(() => (segment === undefined ? api.segments.create(store.id, made.body) : api.segments.update(store.id, segment.id, made.body)));
    if (saved === undefined) return;
    notify(tr(segment === undefined ? 'segments.created' : 'segments.saved'));
    if (segment === undefined) setForm(EMPTY_SEGMENT);
    onSaved();
  }

  const title = tr(segment === undefined ? 'segments.new' : 'segments.edit');
  return (
    <form className="card" aria-label={title} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{title}</h3>
      <TextField label={tr('segments.name')} value={form.name} onChange={(name) => change({ name })} error={say('name')} maxLength={200} required />
      <p className="hint">{tr('segments.all.hint')}</p>
      <div className="field-pair">
        <TextField label={tr('segments.ordersMin')} value={form.ordersMin} onChange={(ordersMin) => change({ ordersMin })} dir="ltr" inputMode="numeric" error={say('ordersMin')} />
        <TextField label={tr('segments.ordersMax')} value={form.ordersMax} onChange={(ordersMax) => change({ ordersMax })} dir="ltr" inputMode="numeric" error={say('ordersMax')} />
      </div>
      <div className="field-pair">
        <TextField label={tr('segments.spentMin')} value={form.spentMin} onChange={(spentMin) => change({ spentMin })} dir="ltr" inputMode="decimal" hint={tr('money.hint', { currency: store.currency })} error={say('spentMin')} />
        <TextField label={tr('segments.spentMax')} value={form.spentMax} onChange={(spentMax) => change({ spentMax })} dir="ltr" inputMode="decimal" error={say('spentMax')} />
      </div>
      <div className="field-pair">
        <TextField label={tr('segments.lastAfter')} value={form.lastAfter} onChange={(lastAfter) => change({ lastAfter })} dir="ltr" inputMode="numeric" placeholder={tr('coupons.expires.placeholder')} maxLength={10} error={say('lastAfter')} />
        <TextField label={tr('segments.lastBefore')} value={form.lastBefore} onChange={(lastBefore) => change({ lastBefore })} dir="ltr" inputMode="numeric" placeholder={tr('coupons.expires.placeholder')} maxLength={10} error={say('lastBefore')} />
      </div>
      <div className="field-pair">
        <TextField label={tr('segments.tag')} value={form.tag} onChange={(tag) => change({ tag })} maxLength={60} error={say('tag')} />
        <TextField label={tr('segments.city')} value={form.city} onChange={(city) => change({ city })} maxLength={60} error={say('city')} />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr(segment === undefined ? 'segments.create' : 'segments.save')}
      </button>
    </form>
  );
}
