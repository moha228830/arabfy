// The bar over the product list when rows are ticked (spec 9.1): archive, change the status, or move every price
// by a percent. Each asks before it writes; the answer says how many changed and why the others did not.
import { useState, type ReactElement } from 'react';
import type { BulkAction, BulkResult } from '../api/bulk-api.ts';
import { named } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';

export function BulkBar({ ids, onClear, onDone }: { readonly ids: readonly string[]; readonly onClear: () => void; readonly onDone: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [status, setStatus] = useState<'draft' | 'active' | 'archived'>('active');
  const [percent, setPercent] = useState('');
  const [skipped, setSkipped] = useState<BulkResult['skipped']>([]);

  async function apply(body: BulkAction, ask: string): Promise<void> {
    if (!(await confirm.ask(ask))) return;
    const result = await action.run(() => api.bulk.update(store.id, { ids, action: body }));
    if (result === undefined) return;
    notify(tr('bulk.done', { count: result.updated.length }));
    setSkipped(result.skipped);
    if (result.skipped.length === 0) onClear();
    onDone();
  }

  return (
    <section className="card" aria-label={tr('bulk.bar')}>
      {confirm.dialog}
      <p role="status">{tr('bulk.selected', { count: ids.length })}</p>
      <div className="row">
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void apply({ kind: 'status', status: 'archived' }, tr('bulk.archive.confirm', { count: ids.length }))}>
          {tr('bulk.archive')}
        </button>
        <div className="field">
          <label htmlFor="bulk-status">{tr('bulk.status')}</label>
          <select id="bulk-status" value={status} onChange={(event) => setStatus(event.target.value === 'draft' ? 'draft' : event.target.value === 'archived' ? 'archived' : 'active')}>
            <option value="draft">{tr('status.draft')}</option>
            <option value="active">{tr('status.active')}</option>
            <option value="archived">{tr('status.archived')}</option>
          </select>
        </div>
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void apply({ kind: 'status', status }, `${tr('bulk.status')}: ${named(lang, 'status.', status)}`)}>
          {tr('bulk.status.apply')}
        </button>
      </div>
      <div className="row">
        <div className="field">
          <label htmlFor="bulk-percent">{tr('bulk.price')}</label>
          <input id="bulk-percent" type="text" inputMode="decimal" dir="ltr" value={percent} onChange={(event) => setPercent(event.target.value)} aria-describedby="bulk-percent-hint" />
          <p id="bulk-percent-hint" className="hint">
            {tr('bulk.price.percent')}
          </p>
        </div>
        <button type="button" className="bordered" disabled={action.busy || percent.trim() === ''} onClick={() => void apply({ kind: 'price', percent: percent.trim() }, tr('bulk.price.confirm', { count: ids.length, percent: percent.trim() }))}>
          {action.busy ? tr('bulk.working') : tr('bulk.price.apply')}
        </button>
        <button type="button" className="bordered" onClick={onClear}>
          {tr('bulk.clear')}
        </button>
      </div>
      <ErrorNotice error={action.error} />
      {skipped.length === 0 ? null : (
        <div className="notice warn" role="status">
          <p>{tr('bulk.skipped', { count: skipped.length })}</p>
          <ul>
            {skipped.map((entry) => (
              <li key={entry.id}>
                <span dir="ltr">{entry.id.slice(0, 8)}</span>: {named(lang, 'bulk.skip.', entry.reason)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
