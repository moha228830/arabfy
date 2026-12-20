// The states every screen shares: loading, failed (with a retry), empty, saved. And the pieces they use.
import { useCallback, useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ApiError } from './http.ts';
import { named, useConsole } from './i18n.ts';

export type Load<T> = { readonly state: 'loading' } | { readonly state: 'error'; readonly error: unknown } | { readonly state: 'ready'; readonly data: T };

export function useLoad<T>(fetcher: () => Promise<T>, key: string): { readonly load: Load<T>; readonly reload: () => void } {
  const [load, setLoad] = useState<Load<T>>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const latest = useRef(fetcher);
  latest.current = fetcher;
  useEffect(() => {
    let current = true;
    setLoad((was) => (was.state === 'ready' && round > 0 ? was : { state: 'loading' }));
    latest.current().then(
      (data) => current && setLoad({ state: 'ready', data }),
      (error: unknown) => current && setLoad({ state: 'error', error }),
    );
    return () => {
      current = false;
    };
  }, [key, round]);
  return { load, reload: useCallback(() => setRound((n) => n + 1), []) };
}

export function messageOf(error: unknown, fallback: string): string {
  return error instanceof ApiError && error.message !== '' ? error.message : fallback;
}

export function Loading(): ReactElement {
  const { tr } = useConsole();
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="sr-only">{tr('state.loading')}</span>
      <div className="skeleton-line" />
      <div className="skeleton-line" />
    </div>
  );
}

export function Failed({ error, onRetry }: { readonly error: unknown; readonly onRetry: () => void }): ReactElement {
  const { tr } = useConsole();
  return (
    <div className="notice error" role="alert">
      <div>
        <strong>{tr('state.error')}</strong>
        <div>{messageOf(error, '')}</div>
      </div>
      <div className="spacer" />
      <button type="button" className="bordered" onClick={onRetry}>
        {tr('state.retry')}
      </button>
    </div>
  );
}

export function Empty({ text }: { readonly text: string }): ReactElement {
  return (
    <div className="empty">
      <p>{text}</p>
    </div>
  );
}

/** Loading, failed or the screen's own drawing of what arrived. */
export function Loaded<T>({ loader, children }: { readonly loader: { readonly load: Load<T>; readonly reload: () => void }; readonly children: (data: T) => ReactNode }): ReactElement {
  if (loader.load.state === 'loading') return <Loading />;
  if (loader.load.state === 'error') return <Failed error={loader.load.error} onRetry={loader.reload} />;
  return <>{children(loader.load.data)}</>;
}

export function StatusPill({ status, prefix = 'status.' }: { readonly status: string; readonly prefix?: string }): ReactElement {
  const { lang } = useConsole();
  const kind = status === 'active' ? 'pill live' : status === 'suspended' || status === 'deleted' ? 'pill fail' : status === 'pending_review' || status === 'pending' ? 'pill warn' : 'pill';
  return <span className={kind}>{named(lang, prefix, status)}</span>;
}

export function Field({ label, value, onChange, type = 'text', dir, required, hint, multiline }: { readonly label: string; readonly value: string; readonly onChange: (v: string) => void; readonly type?: 'text' | 'email' | 'password'; readonly dir?: 'ltr' | 'rtl'; readonly required?: boolean; readonly hint?: string; readonly multiline?: boolean }): ReactElement {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {multiline === true ? (
        <textarea id={id} value={value} dir={dir} required={required} rows={3} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={id} type={type} value={value} dir={dir} required={required} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      )}
      {hint === undefined ? null : <small className="hint">{hint}</small>}
    </div>
  );
}

/** Runs a write, tells the page it worked or why it did not, and refreshes what the screen shows. */
export function useAction(after?: () => void): { readonly run: (job: () => Promise<unknown>) => Promise<boolean>; readonly busy: boolean; readonly error: string | undefined } {
  const { notify, tr } = useConsole();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const run = async (job: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setError(undefined);
    try {
      await job();
      notify(tr('state.saved'));
      after?.();
      return true;
    } catch (caught) {
      setError(messageOf(caught, tr('state.failed')));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { run, busy, error };
}

export function ErrorLine({ text }: { readonly text: string | undefined }): ReactElement | null {
  return text === undefined ? null : (
    <div className="notice error" role="alert">
      {text}
    </div>
  );
}

export function Pager({ offset, limit, total, onChange }: { readonly offset: number; readonly limit: number; readonly total: number; readonly onChange: (offset: number) => void }): ReactElement | null {
  const { tr } = useConsole();
  if (total <= limit) return null;
  return (
    <div className="row">
      <button type="button" className="bordered" disabled={offset === 0} onClick={() => onChange(Math.max(0, offset - limit))}>
        {tr('page.prev')}
      </button>
      <span>{tr('page.of', { from: offset + 1, to: Math.min(total, offset + limit), total })}</span>
      <button type="button" className="bordered" disabled={offset + limit >= total} onClick={() => onChange(offset + limit)}>
        {tr('page.next')}
      </button>
    </div>
  );
}

export const when = (iso: string | null | undefined, lang: string): string => (iso === null || iso === undefined ? '' : new Date(iso).toLocaleString(lang === 'ar' ? 'ar' : 'en'));
