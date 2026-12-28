// Affiliates (spec 18.14): who they are, what each has earned, adding and editing them, and the programme's two settings.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Affiliate, AffiliateSettings } from '../api/marketing-api.ts';
import { formatMinor, normaliseNumber } from '../lib/money.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { AffiliateStatement } from './affiliate-statement.tsx';

export function AffiliatesScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const list = useLoad(() => api.affiliates.list(store.id), store.id);
  const [open, setOpen] = useState<string | undefined>(undefined);
  const [editing, setEditing] = useState<Affiliate | undefined>(undefined);
  const saved = (): void => {
    setEditing(undefined);
    list.reload();
  };
  return (
    <>
      <PageHead title={tr('af.title')} />
      <p className="hint">{tr('af.hint')}</p>
      <Loaded loader={list}>
        {({ storeUrl, affiliates }) => (affiliates.length === 0 ? <Empty title={tr('af.empty')} /> : <List storeUrl={storeUrl} affiliates={affiliates} onOpen={setOpen} onEdit={setEditing} onChanged={list.reload} />)}
      </Loaded>
      {open === undefined ? null : <AffiliateStatement key={open} affiliateId={open} onChanged={list.reload} />}
      <AffiliateForm key={editing?.id ?? 'new'} editing={editing} onSaved={saved} />
      <Settings />
    </>
  );
}

function List(props: { readonly storeUrl: string; readonly affiliates: readonly Affiliate[]; readonly onOpen: (id: string) => void; readonly onEdit: (affiliate: Affiliate) => void; readonly onChanged: () => void }): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const money = (minor: string): string => formatMinor(minor, store.currency, lang);

  async function copy(affiliate: Affiliate): Promise<void> {
    await navigator.clipboard.writeText(`${props.storeUrl}/?ref=${affiliate.code}`);
    notify(tr('af.copied'));
  }
  async function remove(affiliate: Affiliate): Promise<void> {
    if (!(await confirm.ask(tr('af.remove.confirm')))) return;
    const done = await action.run(async () => {
      await api.affiliates.remove(store.id, affiliate.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('af.removed'));
    props.onChanged();
  }

  return (
    <>
      {confirm.dialog}
      <ErrorNotice error={action.error} />
      <div className="table-wrap">
        <table aria-label={tr('af.table')}>
          <thead>
            <tr>
              {(['af.col.name', 'af.col.rate', 'af.col.clicks', 'af.col.orders', 'af.col.pending', 'af.col.payable', 'af.col.paid'] as const).map((key) => (
                <th key={key} scope="col">
                  {tr(key)}
                </th>
              ))}
              <th scope="col" />
            </tr>
          </thead>
          <tbody>
            {props.affiliates.map((a) => (
              <tr key={a.id}>
                <td>
                  {a.name}
                  <div className="hint" dir="ltr">
                    {props.storeUrl}/?ref={a.code}
                  </div>
                  {a.enabled ? null : <span className="pill">{tr('af.off')}</span>}
                </td>
                <td dir="ltr">{a.ratePercent}%</td>
                <td dir="ltr">{a.clicks}</td>
                <td dir="ltr">{a.orders}</td>
                <td dir="ltr">{money(a.pendingMinor)}</td>
                <td dir="ltr">{money(a.payableMinor)}</td>
                <td dir="ltr">{money(a.paidMinor)}</td>
                <td>
                  <button type="button" className="bordered" onClick={() => void copy(a)}>
                    {tr('af.copy')}
                  </button>
                  <button type="button" className="bordered" onClick={() => props.onOpen(a.id)}>
                    {tr('af.statement')}
                  </button>
                  <button type="button" className="bordered" onClick={() => props.onEdit(a)}>
                    {tr('af.edit')}
                  </button>
                  <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(a)}>
                    {tr('af.remove')}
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

function AffiliateForm({ editing, onSaved }: { readonly editing: Affiliate | undefined; readonly onSaved: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [typed, setTyped] = useState({ name: editing?.name ?? '', phone: editing?.phone ?? '', email: editing?.email ?? '', code: editing?.code ?? '', ratePercent: editing?.ratePercent ?? '' });
  const [enabled, setEnabled] = useState(editing?.enabled ?? true);
  const action = useAction();
  const title = editing === undefined ? tr('af.new') : tr('af.editing', { name: editing.name });

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const body = { ...typed, ratePercent: normaliseNumber(typed.ratePercent), enabled };
    const done = await action.run(async () => {
      await (editing === undefined ? api.affiliates.create(store.id, body) : api.affiliates.update(store.id, editing.id, body));
      return true;
    });
    if (done === undefined) return;
    notify(tr('af.saved'));
    setTyped({ name: '', phone: '', email: '', code: '', ratePercent: '' });
    onSaved();
  }

  const field = (key: keyof typeof typed, label: string, ltr = false): ReactElement => (
    <TextField label={label} value={typed[key]} onChange={(v) => setTyped((was) => ({ ...was, [key]: v }))} {...(ltr ? { dir: 'ltr' as const } : {})} />
  );
  return (
    <form className="card" aria-label={title} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{title}</h2>
      <div className="field-pair">
        {field('name', tr('af.name'))}
        {field('ratePercent', tr('af.rate'), true)}
      </div>
      <div className="field-pair">
        {field('phone', tr('af.phone'), true)}
        {field('email', tr('af.email'), true)}
      </div>
      {field('code', tr('af.code'), true)}
      <CheckField label={tr('af.enabled')} checked={enabled} onChange={setEnabled} />
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('af.save')}
      </button>
    </form>
  );
}

function Settings(): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const settings = useLoad(() => api.affiliates.settings(store.id), `affiliate-settings|${store.id}`);
  return <Loaded loader={settings}>{(data) => <SettingsForm initial={data} />}</Loaded>;
}

function SettingsForm({ initial }: { readonly initial: AffiliateSettings }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [days, setDays] = useState(String(initial.cookieDays));
  const [window, setWindow] = useState(String(initial.returnWindowDays));
  const action = useAction();

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const saved = await action.run(() => api.affiliates.saveSettings(store.id, { cookieDays: Number(normaliseNumber(days)), returnWindowDays: Number(normaliseNumber(window)) }));
    if (saved !== undefined) notify(tr('af.settings.saved'));
  }

  return (
    <form className="card" aria-label={tr('af.settings')} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{tr('af.settings')}</h2>
      <div className="field-pair">
        <TextField label={tr('af.cookie_days')} value={days} onChange={setDays} dir="ltr" inputMode="numeric" />
        <TextField label={tr('af.window_days')} value={window} onChange={setWindow} dir="ltr" inputMode="numeric" />
      </div>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('af.settings.save')}
      </button>
    </form>
  );
}
