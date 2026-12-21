// The CSV import of the product list (spec 9.1): choose a file, preview it (nothing is written), read the
// errors line by line, and only when it is clean press import, which writes it all in one go or not at all.
import { useState, type ReactElement } from 'react';
import type { ImportReport } from '../api/bulk-api.ts';
import { named } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const SHOWN_CODE = /^import\./u;

export function ImportPanel({ onClose, onDone }: { readonly onClose: () => void; readonly onDone: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [csv, setCsv] = useState<string | undefined>(undefined);
  const [report, setReport] = useState<ImportReport | undefined>(undefined);

  async function choose(file: File | undefined): Promise<void> {
    setReport(undefined);
    action.clear();
    // The BOM an Excel file starts with is read as text and left for the server to strip.
    setCsv(file === undefined ? undefined : await file.text());
  }
  async function run(apply: boolean): Promise<void> {
    if (csv === undefined) return;
    const result = await action.run(() => api.bulk.importCsv(store.id, { csv, apply }));
    if (result === undefined) return;
    setReport(result);
    if (apply && result.applied) {
      notify(result.skippedCount > 0 ? tr('import.done.skipped', { products: result.products, variants: result.variants, skipped: result.skippedCount }) : tr('import.done', { products: result.products, variants: result.variants }));
      onDone();
      onClose();
    }
  }

  const clean = report !== undefined && !report.applied && report.errorCount === 0;
  // Nothing to write when every product of the file is already in the store.
  const something = clean && report.products > 0;
  return (
    <section className="card" aria-label={tr('import.title')}>
      <h2>{tr('import.title')}</h2>
      <p className="hint">{tr('import.hint')}</p>
      <div className="field">
        <label htmlFor="import-file">{tr('import.file')}</label>
        <input id="import-file" type="file" accept=".csv,text/csv" onChange={(event) => void choose(event.target.files?.[0])} />
      </div>
      <ErrorNotice error={action.error} />
      <div className="actions">
        <button type="button" className="bordered" disabled={action.busy || csv === undefined} onClick={() => void run(false)}>
          {action.busy ? tr('import.previewing') : tr('import.preview')}
        </button>
        <button type="button" className="primary" disabled={action.busy || !something} onClick={() => void run(true)}>
          {tr('import.apply')}
        </button>
        <button type="button" className="bordered" onClick={onClose}>
          {tr('import.close')}
        </button>
      </div>
      {report === undefined ? null : (
        <div role="status">
          {clean ? <p className="notice">{tr('import.clean')} {something ? tr('import.summary', { products: report.products, variants: report.variants }) : tr('import.nothing_new')}</p> : null}
          {report.skippedCount === 0 ? null : (
            <>
              <p className="notice">
                {tr('import.skipped', { count: report.skippedCount })} {report.skipped.length < report.skippedCount ? tr('import.skipped.shown', { shown: report.skipped.length }) : ''}
              </p>
              <div className="table-wrap">
                <table aria-label={tr('import.skipped.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('import.col.line')}</th>
                      <th scope="col">{tr('import.col.handle')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.skipped.map((skip) => (
                      <tr key={`${String(skip.line)}-${skip.handle}`}>
                        <td>{skip.line}</td>
                        <td dir="ltr">{skip.handle}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
          {report.errorCount === 0 ? null : (
            <>
              <p className="notice warn">
                {tr('import.errors', { count: report.errorCount })} {report.errors.length < report.errorCount ? tr('import.errors.shown', { shown: report.errors.length }) : ''}
              </p>
              <div className="table-wrap">
                <table aria-label={tr('import.errors.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('import.col.line')}</th>
                      <th scope="col">{tr('import.col.problem')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.errors.map((error, index) => (
                      <tr key={`${String(error.line)}-${error.code}-${String(index)}`}>
                        <td>{error.line === 0 ? tr('import.file.whole') : error.line}</td>
                        <td>{named(lang, 'import.err.', SHOWN_CODE.test(error.code) ? error.code.slice(7) : error.code)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
