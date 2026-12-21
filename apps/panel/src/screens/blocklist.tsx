// The numbers blocked from ordering (spec 10.2): a number is added with an optional reason and can be lifted.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { BlockedPhone } from '../api/sales-schemas.ts';
import { blockBody } from '../lib/sales-forms.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import type { MessageKey } from '../lib/i18n.ts';

export function BlocklistSection(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const list = useLoad<readonly BlockedPhone[]>(() => api.orders.blocked(store.id), store.id);
  return (
    <section aria-labelledby="block-title">
      <h2 id="block-title" className="section-title">
        {tr('block.title')}
      </h2>
      <p className="hint">{tr('block.hint')}</p>
      <Loaded loader={list}>{(entries) => (entries.length === 0 ? <Empty title={tr('block.empty')} /> : <BlockTable entries={entries} onRemoved={list.reload} />)}</Loaded>
      <BlockForm onAdded={list.reload} />
    </section>
  );
}

function BlockTable({ entries, onRemoved }: { readonly entries: readonly BlockedPhone[]; readonly onRemoved: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();

  async function remove(entry: BlockedPhone): Promise<void> {
    if (!(await confirm.ask(tr('block.remove.confirm')))) return;
    const done = await action.run(async () => {
      await api.orders.unblock(store.id, entry.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('block.removed'));
    onRemoved();
  }

  return (
    <>
      {confirm.dialog}
      <ErrorNotice error={action.error} />
      <div className="table-wrap">
        <table aria-label={tr('block.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('block.col.phone')}</th>
              <th scope="col">{tr('block.col.reason')}</th>
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td dir="ltr">{entry.phone}</td>
                <td>{entry.reason}</td>
                <td>
                  <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(entry)}>
                    {tr('block.remove')}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function BlockForm({ onAdded }: { readonly onAdded: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [phone, setPhone] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Readonly<Partial<Record<'phone' | 'reason', MessageKey>>>>({});
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = blockBody({ phone, reason });
    if (!made.ok) {
      setErrors(made.errors);
      return;
    }
    const added = await action.run(() => api.orders.block(store.id, made.body));
    if (added === undefined) return;
    notify(tr('block.added'));
    setPhone('');
    setReason('');
    onAdded();
  }

  const say = (key: MessageKey | undefined): string | undefined => (key === undefined ? undefined : tr(key));
  return (
    <form className="card" aria-label={tr('block.new')} onSubmit={(event) => void submit(event)} noValidate>
      <h3>{tr('block.new')}</h3>
      <div className="field-pair">
        <TextField label={tr('block.phone')} value={phone} onChange={(value) => { setPhone(value); setErrors({}); }} dir="ltr" inputMode="text" error={say(errors.phone)} required />
        <TextField label={tr('block.reason')} value={reason} onChange={(value) => { setReason(value); setErrors({}); }} error={say(errors.reason)} />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('block.add')}
      </button>
    </form>
  );
}
