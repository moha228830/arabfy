// The small pieces every screen is made of: a heading row, the loading, error and empty states (spec 13.6),
// a status pill, and the confirmation of a save. Plain markup in the page's classes (styles/panel.css).
import type { ReactElement, ReactNode } from 'react';
import { named } from '../lib/i18n.ts';
import { messageOf } from './errors.ts';
import { usePanel } from './context.tsx';
import type { Loader } from './use-load.ts';

export function PageHead({ title, children }: { readonly title: string; readonly children?: ReactNode }): ReactElement {
  return (
    <div className="page-head">
      <h1>{title}</h1>
      <div className="spacer" />
      {children}
    </div>
  );
}

export function Loading(): ReactElement {
  const { tr } = usePanel();
  return (
    <div className="loading" role="status" aria-live="polite">
      <span className="sr-only">{tr('state.loading')}</span>
      <div className="skeleton-line" />
      <div className="skeleton-line" />
      <div className="skeleton-line" />
    </div>
  );
}

/** A refusal or a failure, in words, beside the thing it came from. */
export function ErrorNotice({ error }: { readonly error: unknown }): ReactElement | null {
  const { lang } = usePanel();
  if (error === undefined) return null;
  return (
    <p className="notice error" role="alert">
      {messageOf(lang, error)}
    </p>
  );
}

export function LoadFailed({ error, onRetry }: { readonly error: unknown; readonly onRetry: () => void }): ReactElement {
  const { tr, lang } = usePanel();
  return (
    <div className="notice error" role="alert">
      <div>
        <strong>{tr('state.error')}</strong>
        <div>{messageOf(lang, error)}</div>
      </div>
      <div className="spacer" />
      <button type="button" className="bordered" onClick={onRetry}>
        {tr('state.retry')}
      </button>
    </div>
  );
}

/** Draws a loader's three states; `children` gets the data once it is ready. */
export function Loaded<T>({ loader, children }: { readonly loader: Loader<T>; readonly children: (data: T) => ReactNode }): ReactElement {
  const { load, reload } = loader;
  if (load.state === 'loading') return <Loading />;
  if (load.state === 'error') return <LoadFailed error={load.error} onRetry={reload} />;
  return <>{children(load.data)}</>;
}

export function Empty({ title, hint, children }: { readonly title?: string; readonly hint?: string; readonly children?: ReactNode }): ReactElement {
  return (
    <div className="empty">
      {title === undefined ? null : <h2>{title}</h2>}
      {hint === undefined ? null : <p>{hint}</p>}
      {children}
    </div>
  );
}

/** The state of a product, a collection or an entry; `of="store"` is the state of the store itself (under review, suspended, closed). */
export function StatusPill({ status, of = 'item' }: { readonly status: string; readonly of?: 'item' | 'store' }): ReactElement {
  const { lang } = usePanel();
  const warn = of === 'store' ? status === 'suspended' || status === 'closed' || status === 'pending_review' : status === 'archived';
  return <span className={status === 'active' ? 'pill live' : warn ? 'pill warn' : 'pill'}>{named(lang, of === 'store' ? 'store.status.' : 'status.', status)}</span>;
}

/** The confirmation of a save, announced politely and shown for a few seconds. */
export function Toast({ message }: { readonly message: string | undefined }): ReactElement {
  return (
    <div role="status" aria-live="polite">
      {message === undefined ? null : <div className="toast">{message}</div>}
    </div>
  );
}
