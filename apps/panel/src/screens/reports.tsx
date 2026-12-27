// The reports hub (spec 18.10): every report the member may open, with a line saying what it answers.
import type { ReactElement } from 'react';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { PageHead } from '../ui/parts.tsx';
import { reportsFor } from './report-list.ts';

export function ReportsScreen(): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  return (
    <>
      <PageHead title={tr('reports.title')} />
      <p className="hint">{tr('reports.hint')}</p>
      {reportsFor(store, store.id).map((entry) => (
        <div className="card" key={entry.key} data-report={entry.key}>
          <h2>
            <a href={hashOf(entry.route(store.id))}>{tr(entry.label)}</a>
          </h2>
          <p className="hint">{tr(entry.hint)}</p>
        </div>
      ))}
    </>
  );
}
