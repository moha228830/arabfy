// The list of products (spec 13.4): a table with its status and variants, a filter by status, a search, and
// the way to a new product. The list is paged by the server and says how many products there are in all; a
// search answers with hits, which carry neither a variant count nor a total.
import { useState, type ReactElement } from 'react';
import { pick } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';
import { BulkBar } from './product-bulk.tsx';
import { ImportPanel } from './product-import.tsx';

const PAGE = 50;

interface Row {
  readonly id: string;
  readonly handle: string;
  readonly status: string;
  readonly titleAr: string;
  readonly titleEn: string;
  readonly variantCount: number | undefined;
}

interface Shown {
  readonly rows: readonly Row[];
  /** What the store holds under this filter; undefined for a search. */
  readonly total: number | undefined;
  /** Where the page after this one starts; null at the end of the list. */
  readonly next: string | null;
}

export function ProductsScreen(): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const [status, setStatus] = useState('');
  const [query, setQuery] = useState('');
  // The place each page after the first starts: a page is asked for by the row the one before it ended on.
  const [trail, setTrail] = useState<readonly string[]>([]);
  const pageNo = trail.length;
  const after = trail.at(-1);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [importing, setImporting] = useState(false);
  const searching = query.trim() !== '';

  const shown = useLoad<Shown>(
    async () => {
      if (searching) return { rows: (await api.products.search(store.id, query.trim())).map((hit) => ({ ...hit, variantCount: undefined })), total: undefined, next: null };
      const page = await api.products.list(store.id, { limit: PAGE, ...(after === undefined ? {} : { after }), ...(status === '' ? {} : { status }) });
      return { rows: page.items, total: page.total, next: page.next };
    },
    `${store.id}|${status}|${query.trim()}|${after ?? ''}`,
  );

  return (
    <>
      <PageHead title={tr('products.title')}>
        <button type="button" className="bordered" onClick={() => setImporting((on) => !on)}>
          {tr('import.open')}
        </button>
        <a className="btn primary" href={hashOf({ screen: 'product-new', storeId: store.id })}>
          {tr('products.new')}
        </a>
      </PageHead>
      {importing ? <ImportPanel onClose={() => setImporting(false)} onDone={shown.reload} /> : null}
      {picked.size === 0 ? null : <BulkBar ids={[...picked]} onClear={() => setPicked(new Set())} onDone={shown.reload} />}
      <div className="row">
        <div className="field">
          <label htmlFor="product-search">{tr('products.search')}</label>
          <input id="product-search" type="search" value={query} onChange={(event) => { setQuery(event.target.value); setTrail([]); }} />
        </div>
        <div className="field">
          <label htmlFor="product-status">{tr('products.filter')}</label>
          <select id="product-status" value={status} disabled={searching} onChange={(event) => { setStatus(event.target.value); setTrail([]); }}>
            <option value="">{tr('products.filter.all')}</option>
            <option value="draft">{tr('status.draft')}</option>
            <option value="active">{tr('status.active')}</option>
            <option value="archived">{tr('status.archived')}</option>
          </select>
        </div>
      </div>
      <Loaded loader={shown}>
        {({ rows, total, next: following }) =>
          (total === undefined ? rows.length === 0 : total === 0) ? (
            searching || status !== '' ? (
              <Empty title={tr('products.noresults')} />
            ) : (
              <Empty title={tr('products.empty')} hint={tr('products.empty.hint')} />
            )
          ) : (
            <>
              <div className="table-wrap">
                <table aria-label={tr('products.table')}>
                  <thead>
                    <tr>
                      <th scope="col">
                        <input type="checkbox" aria-label={tr('bulk.select.all')} checked={rows.length > 0 && rows.every((row) => picked.has(row.id))} onChange={(event) => setPicked(event.target.checked ? new Set([...picked, ...rows.map((row) => row.id)]) : new Set([...picked].filter((id) => !rows.some((row) => row.id === id))))} />
                      </th>
                      <th scope="col">{tr('products.col.title')}</th>
                      <th scope="col">{tr('products.col.status')}</th>
                      <th scope="col">{tr('products.col.variants')}</th>
                      <th scope="col">{tr('products.col.handle')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id}>
                        <td>
                          <input type="checkbox" aria-label={tr('bulk.select.row', { title: pick(lang, row.titleAr, row.titleEn) })} checked={picked.has(row.id)} onChange={(event) => setPicked((now) => { const next = new Set(now); if (event.target.checked) next.add(row.id); else next.delete(row.id); return next; })} />
                        </td>
                        <td>
                          <a href={hashOf({ screen: 'product', storeId: store.id, productId: row.id })}>{pick(lang, row.titleAr, row.titleEn)}</a>
                        </td>
                        <td>
                          <StatusPill status={row.status} />
                        </td>
                        <td>{row.variantCount === undefined ? '—' : row.variantCount}</td>
                        <td dir="ltr">{row.handle}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {total === undefined ? null : (
                <nav className="row" aria-label={tr('products.pager')}>
                  <button type="button" className="bordered" disabled={pageNo === 0} onClick={() => setTrail((was) => was.slice(0, -1))}>
                    {tr('products.prev')}
                  </button>
                  <span role="status" aria-live="polite">
                    {tr('products.range', { from: pageNo * PAGE + (rows.length === 0 ? 0 : 1), to: pageNo * PAGE + rows.length, total })}
                  </span>
                  <button type="button" className="bordered" disabled={following === null} onClick={() => setTrail((was) => (following === null ? was : [...was, following]))}>
                    {tr('products.next')}
                  </button>
                </nav>
              )}
            </>
          )
        }
      </Loaded>
    </>
  );
}
