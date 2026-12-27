// A background export (spec 18.10): the button asks for the file, the screen says it is being prepared and looks again until it
// is ready, then offers the signed link. Used by every report and by the store's own lists.
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { ExportView, ReportRange } from '../api/reports-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const POLL_MS = 1000;

const waiting = (job: ExportView | null | undefined): boolean => job !== null && job !== undefined && (job.status === 'queued' || job.status === 'running');

export function ExportJob({ kind, label, range }: { readonly kind: string; readonly label: string; readonly range?: ReportRange }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const action = useAction();
  const [job, setJob] = useState<ExportView | null | undefined>(undefined);
  const busy = action.busy || waiting(job);

  const look = useCallback(() => api.reports.latestExport(store.id, kind).then((answer) => setJob(answer.export)), [api, store.id, kind]);

  useEffect(() => {
    if (!waiting(job)) return undefined;
    const timer = setTimeout(() => {
      // A look that fails (a dropped connection) is tried again on the next tick.
      look().catch(() => setJob((was) => (was === undefined || was === null ? was : { ...was })));
    }, POLL_MS);
    return () => clearTimeout(timer);
  }, [job, look]);

  async function ask(): Promise<void> {
    const answer = await action.run(() => api.reports.requestExport(store.id, kind, range ?? {}, lang));
    if (answer !== undefined) setJob(answer.export);
  }

  return (
    <div className="actions" data-export-job={kind}>
      <button type="button" className="bordered" disabled={busy} data-export={kind} onClick={() => void ask()}>
        {busy ? tr('reports.export.preparing') : label}
      </button>
      {job?.status === 'ready' && job.downloadPath !== null ? (
        <a className="btn bordered" href={job.downloadPath} download={job.filename} data-download>
          {tr('reports.export.download')}
        </a>
      ) : null}
      {job?.status === 'failed' ? <p className="notice warn">{tr('reports.export.failed')}</p> : null}
      <ErrorNotice error={action.error} />
    </div>
  );
}
