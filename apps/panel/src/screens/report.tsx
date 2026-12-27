// One report (spec 18.10): the range in the store's days, the numbers in a table and the same numbers as a chart, the period
// before where it means something, and the export of the whole.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { ReportRange, ReportView } from '../api/reports-api.ts';
import { named, type MessageKey } from '../lib/i18n.ts';
import { formatMinor } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { ExportJob } from './export-job.tsx';
import { ReportChart } from './report-chart.tsx';
import type { ReportKind } from './report-list.ts';

type Column = ReportView['columns'][number];
type Period = 'day' | 'week' | 'month';
const PERIODS: readonly Period[] = ['day', 'week', 'month'];
const SERIES: ReadonlySet<string> = new Set(['sales', 'refunds', 'customers']);

function useCell(currency: string): (column: Column, value: string | undefined) => string {
  const { lang, tr } = usePanel();
  return (column, value) => {
    if (value === undefined) return '';
    if (column.type === 'money') return formatMinor(value, currency, lang);
    if (column.key === 'method') return named(lang, 'reports.method.', value);
    if (column.key === 'carrier' && value === '') return tr('reports.carrier.none');
    return value;
  };
}

function Table({ view }: { readonly view: ReportView }): ReactElement {
  const { lang, tr } = usePanel();
  const cell = useCell(view.currency);
  const [first] = view.columns;
  const summary = (title: MessageKey, row: ReportView['totals'], kind: string) =>
    row === null ? null : (
      <tr data-summary={kind}>
        {view.columns.map((column, index) => (index === 0 ? <th key={column.key} scope="row">{tr(title)}</th> : <td key={column.key} data-col={column.key}>{cell(column, row[column.key])}</td>))}
      </tr>
    );
  if (view.rows.length === 0 || first === undefined) return <Empty title={tr('reports.empty')} />;
  return (
    <div className="table-wrap">
      <table aria-label={tr('reports.table')}>
        <thead>
          <tr>
            {view.columns.map((column) => (
              <th key={column.key} scope="col">
                {named(lang, 'reports.col.', column.key)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {view.rows.map((row, index) => (
            <tr key={row['id'] ?? `${row[first.key] ?? ''}-${index}`}>
              {view.columns.map((column) => (
                <td key={column.key} data-col={column.key}>
                  {cell(column, row[column.key])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        <tfoot>
          {summary('reports.total', view.totals, 'total')}
          {summary('reports.previous', view.previous, 'previous')}
        </tfoot>
      </table>
    </div>
  );
}

function Results({ view }: { readonly view: ReportView }): ReactElement {
  const { lang, tr } = usePanel();
  const cell = useCell(view.currency);
  const [first] = view.columns;
  const chart = view.columns.find((c) => c.key === view.chart);
  const bars = first === undefined || chart === undefined ? [] : view.rows.map((row) => ({ label: cell(first, row[first.key]), value: row[chart.key] ?? '0', shown: cell(chart, row[chart.key]) }));
  return (
    <>
      {chart === undefined || view.rows.length === 0 ? null : (
        <div className="card">
          <h2>{tr('reports.chart', { name: named(lang, 'reports.col.', chart.key) })}</h2>
          <ReportChart bars={bars} title={tr('reports.chart', { name: named(lang, 'reports.col.', chart.key) })} />
        </div>
      )}
      <Table view={view} />
    </>
  );
}

export function ReportScreen({ kind }: { readonly kind: ReportKind }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const [range, setRange] = useState<ReportRange>({ by: 'day' });
  const [draft, setDraft] = useState<{ from: string; to: string; by: Period }>({ from: '', to: '', by: 'day' });
  const loader = useLoad(() => api.reports.read(store.id, kind, range, lang), `report:${store.id}:${kind}:${lang}:${JSON.stringify(range)}`);
  const loaded = loader.load.state === 'ready' ? loader.load.data : undefined;
  const ranged = kind !== 'top-customers';

  function show(event: FormEvent): void {
    event.preventDefault();
    setRange({ from: draft.from, to: draft.to, by: draft.by });
  }

  return (
    <>
      <PageHead title={tr(`reports.kind.${kind}`)}>
        <a className="btn bordered" href={hashOf({ screen: 'reports', storeId: store.id })}>
          {tr('reports.back')}
        </a>
      </PageHead>
      <p className="hint">{tr(`reports.hint.${kind}`)}</p>
      {ranged ? (
        <form className="card filters actions" aria-label={tr(`reports.kind.${kind}`)} onSubmit={show}>
          <div className="field">
            <label htmlFor="report-from">{tr('reports.from')}</label>
            <input id="report-from" type="date" value={draft.from || (loaded?.from ?? '')} onChange={(e) => setDraft({ ...draft, from: e.target.value })} />
          </div>
          <div className="field">
            <label htmlFor="report-to">{tr('reports.to')}</label>
            <input id="report-to" type="date" value={draft.to || (loaded?.to ?? '')} onChange={(e) => setDraft({ ...draft, to: e.target.value })} />
          </div>
          {SERIES.has(kind) ? (
            <div className="field">
              <label htmlFor="report-by">{tr('reports.by')}</label>
              <select id="report-by" value={draft.by} onChange={(e) => setDraft({ ...draft, by: PERIODS.find((p) => p === e.target.value) ?? 'day' })}>
                {PERIODS.map((p) => (
                  <option key={p} value={p}>
                    {tr(`reports.by.${p}`)}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
          <button type="submit">{tr('reports.apply')}</button>
        </form>
      ) : null}
      <Loaded loader={loader}>{(view) => <Results view={view} />}</Loaded>
      <ExportJob key={`${kind}:${JSON.stringify(range)}`} kind={kind} label={tr('reports.export')} range={range} />
    </>
  );
}
