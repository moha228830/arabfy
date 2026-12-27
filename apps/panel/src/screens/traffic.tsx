// Visits and sources (spec 18.11): the purchase funnel, visits over time, where visitors came from, the campaigns,
// landing pages, viewed products and devices. Every number is the server's; only the rates are divided here.
import { useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import type { TrafficQuery, TrafficReport } from '../api/traffic-api.ts';
import { named, pick, type MessageKey } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';

/** A share with at most one decimal; a dash when there is nothing to divide by. */
function rate(part: number, whole: number): string {
  return whole === 0 ? '—' : `${String(Math.round((part * 1000) / whole) / 10)}%`;
}

/** A date or a zone name inside an Arabic sentence, kept in its own order. */
const isolate = (text: string): string => `\u2068${text}\u2069`;

export function TrafficScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [query, setQuery] = useState<TrafficQuery>({ from: '', to: '', grain: 'day' });
  const report = useLoad(() => api.traffic.report(store.id, query), `${store.id}|${query.from}|${query.to}|${query.grain}`);
  return (
    <>
      <PageHead title={tr('traffic.title')} />
      <p className="hint">{tr('traffic.hint')}</p>
      <PeriodForm query={query} onAsk={setQuery} />
      <Loaded loader={report}>{(data) => <Numbers report={data} />}</Loaded>
    </>
  );
}

function PeriodForm({ query, onAsk }: { readonly query: TrafficQuery; readonly onAsk: (query: TrafficQuery) => void }): ReactElement {
  const { tr } = usePanel();
  const [draft, setDraft] = useState(query);
  function ask(event: FormEvent): void {
    event.preventDefault();
    onAsk(draft);
  }
  const date = (field: 'from' | 'to', label: MessageKey): ReactElement => (
    <div className="field">
      <label htmlFor={`traffic-${field}`}>{tr(label)}</label>
      <input id={`traffic-${field}`} type="date" value={draft[field]} onChange={(e) => setDraft({ ...draft, [field]: e.target.value })} />
    </div>
  );
  return (
    <form className="row filters card" onSubmit={ask}>
      {date('from', 'traffic.from')}
      {date('to', 'traffic.to')}
      <div className="field">
        <label htmlFor="traffic-grain">{tr('traffic.grain')}</label>
        <select id="traffic-grain" value={draft.grain} onChange={(e) => setDraft({ ...draft, grain: e.target.value })}>
          <option value="day">{tr('traffic.grain.day')}</option>
          <option value="week">{tr('traffic.grain.week')}</option>
          <option value="month">{tr('traffic.grain.month')}</option>
        </select>
      </div>
      <button type="submit" className="bordered">{tr('traffic.show')}</button>
    </form>
  );
}

interface Row {
  readonly key: string;
  readonly cells: readonly ReactNode[];
}

/** One section: a heading and its table; nothing at all when it has no rows. */
function Section({ title, table, columns, rows }: { readonly title: MessageKey; readonly table: MessageKey; readonly columns: readonly MessageKey[]; readonly rows: readonly Row[] }): ReactElement | null {
  const { tr } = usePanel();
  if (rows.length === 0) return null;
  return (
    <section>
      <h2 className="section-title">{tr(title)}</h2>
      <div className="table-wrap">
        <table aria-label={tr(table)}>
          <thead>
            <tr>
              {columns.map((column) => (
                <th key={column} scope="col">
                  {tr(column)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key}>
                {row.cells.map((cell, index) => (
                  <td key={columns[index]}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

const OUTCOME: readonly MessageKey[] = ['traffic.col.sessions', 'traffic.col.orders', 'traffic.col.conversion'];
const outcome = (row: { readonly sessions: number; readonly orders: number; readonly ordered: number }): ReactNode[] => [row.sessions, row.orders, rate(row.ordered, row.sessions)];

function Numbers({ report }: { readonly report: TrafficReport }): ReactElement {
  const { tr, lang } = usePanel();
  const { totals } = report;
  if (totals.sessions === 0 && report.series.length === 0) return <Empty title={tr('traffic.empty')} />;
  const funnel: readonly (readonly [MessageKey, number])[] = [
    ['traffic.step.sessions', totals.sessions],
    ['traffic.step.viewed', totals.viewedProduct],
    ['traffic.step.carted', totals.addedToCart],
    ['traffic.step.checkout', totals.reachedCheckout],
    ['traffic.step.ordered', totals.ordered],
  ];
  return (
    <>
      <p className="hint">{tr('traffic.period', { from: isolate(report.from), to: isolate(report.to), zone: isolate(report.timeZone) })}</p>
      <Section
        title="traffic.funnel.title"
        table="traffic.funnel.table"
        columns={['traffic.col.step', 'traffic.col.sessions', 'traffic.col.rate']}
        rows={funnel.map(([step, count]) => ({ key: step, cells: [tr(step), count, rate(count, totals.sessions)] }))}
      />
      <Section
        title="traffic.series.title"
        table="traffic.series.table"
        columns={['traffic.col.date', 'traffic.col.sessions', 'traffic.col.visitors', 'traffic.col.orders']}
        rows={report.series.map((b) => ({ key: b.date, cells: [<bdi key="date">{b.date}</bdi>, b.sessions, b.visitors, b.orders] }))}
      />
      <Section
        title="traffic.sources.title"
        table="traffic.sources.table"
        columns={['traffic.col.source', ...OUTCOME]}
        rows={report.sources.map((s) => ({ key: s.source, cells: [named(lang, 'traffic.source.', s.source), ...outcome(s)] }))}
      />
      <Section
        title="traffic.campaigns.title"
        table="traffic.campaigns.table"
        columns={['traffic.col.campaign', 'traffic.col.utm', ...OUTCOME]}
        rows={report.campaigns.map((c) => ({
          key: `${c.campaign}|${c.utmSource}|${c.utmMedium}`,
          cells: [<bdi key="name">{c.campaign}</bdi>, <bdi key="utm">{[c.utmSource, c.utmMedium].filter((v) => v !== '').join(' / ')}</bdi>, ...outcome(c)],
        }))}
      />
      <Section
        title="traffic.landing.title"
        table="traffic.landing.table"
        columns={['traffic.col.page', ...OUTCOME]}
        rows={report.landingPages.map((p) => {
          const title = pick(lang, p.titleAr, p.titleEn);
          const kind = named(lang, 'traffic.page.', p.page);
          return { key: `${p.page}|${p.id}`, cells: [title === '' ? kind : `${kind}: ${title}`, ...outcome(p)] };
        })}
      />
      <Section
        title="traffic.products.title"
        table="traffic.products.table"
        columns={['traffic.col.product', 'traffic.col.viewed', 'traffic.col.added', 'traffic.col.addrate']}
        rows={report.products.map((p) => ({ key: p.productId, cells: [pick(lang, p.titleAr, p.titleEn), p.viewed, p.addedToCart, rate(p.addedToCart, p.viewed)] }))}
      />
      <Section
        title="traffic.devices.title"
        table="traffic.devices.table"
        columns={['traffic.col.device', ...OUTCOME]}
        rows={report.devices.map((d) => ({ key: d.device, cells: [named(lang, 'traffic.device.', d.device), ...outcome(d)] }))}
      />
    </>
  );
}
