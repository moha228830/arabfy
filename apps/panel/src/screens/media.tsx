// The media library (spec 9.6): the store's pictures, uploaded here and chosen from the entry forms. A file
// is sent as it is; the server decides whether it is a picture and says why when it is not.
import { useCallback, useEffect, useState, type ChangeEvent, type ReactElement } from 'react';
import type { MediaItem } from '../api/schemas.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loading, LoadFailed, PageHead } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';

const PAGE = 48;

type State = { readonly state: 'loading' } | { readonly state: 'error'; readonly error: unknown } | { readonly state: 'ready'; readonly items: readonly MediaItem[]; readonly next: string | undefined };

export function MediaScreen(): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [view, setView] = useState<State>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const upload = useAction();
  const remove = useAction();

  useEffect(() => {
    let current = true;
    setView((was) => (was.state === 'ready' ? was : { state: 'loading' }));
    api.media.list(store.id, { limit: PAGE }).then(
      (page) => current && setView({ state: 'ready', items: page.items, next: page.next }),
      (error: unknown) => current && setView({ state: 'error', error }),
    );
    return () => {
      current = false;
    };
  }, [api, store.id, round]);

  const more = useCallback(async (after: string): Promise<void> => {
    const page = await api.media.list(store.id, { limit: PAGE, after });
    setView((was) => (was.state === 'ready' ? { state: 'ready', items: [...was.items, ...page.items], next: page.next } : was));
  }, [api, store.id]);
  const loadMore = useAction();
  const confirm = useConfirm();

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target;
    const file = input.files?.[0];
    if (file === undefined) return;
    const done = await upload.run(async () => api.media.upload(store.id, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name, contentType: file.type }));
    input.value = '';
    if (done === undefined) return;
    notify(tr('media.uploaded'));
    setRound((n) => n + 1);
  }

  async function erase(id: string): Promise<void> {
    if (!(await confirm.ask(tr('media.delete.confirm')))) return;
    const done = await remove.run(async () => { await api.media.remove(store.id, id); return true; });
    if (done === undefined) return;
    notify(tr('media.deleted'));
    setView((was) => (was.state === 'ready' ? { ...was, items: was.items.filter((item) => item.id !== id) } : was));
  }

  return (
    <>
      {confirm.dialog}
      <PageHead title={tr('media.title')} />
      <div className="card">
        <div className="field">
          <label htmlFor="media-file">{tr('media.upload')}</label>
          <input id="media-file" type="file" accept="image/*" disabled={upload.busy} onChange={(event) => void choose(event)} />
        </div>
        <ErrorNotice error={upload.error} />
      </div>
      <ErrorNotice error={remove.error} />
      {view.state === 'loading' ? <Loading /> : null}
      {view.state === 'error' ? <LoadFailed error={view.error} onRetry={() => setRound((n) => n + 1)} /> : null}
      {view.state === 'ready' && view.items.length === 0 ? <Empty title={tr('media.empty')} hint={tr('media.empty.hint')} /> : null}
      {view.state === 'ready' && view.items.length > 0 ? (
        <>
          <ul className="media-grid" aria-label={tr('media.list')}>
            {view.items.map((item, index) => {
              const n = index + 1;
              return (
                <li key={item.id} className="media-card">
                  <img src={item.url} alt={tr('media.picture', { n })} width={item.width ?? undefined} height={item.height ?? undefined} loading="lazy" />
                  <div className="media-meta">
                    <span dir="ltr">{item.width === null || item.height === null ? '' : `${String(item.width)}×${String(item.height)}`}</span>
                    <span>{tr('media.size', { size: Math.max(1, Math.round(item.byteSize / 1024)) })}</span>
                  </div>
                  <button type="button" className="bordered danger" disabled={remove.busy} onClick={() => void erase(item.id)}>
                    {tr('media.delete', { n })}
                  </button>
                </li>
              );
            })}
          </ul>
          <ErrorNotice error={loadMore.error} />
          {view.next === undefined ? null : (
            <button type="button" className="bordered" disabled={loadMore.busy} onClick={() => { const after = view.next; if (after !== undefined) void loadMore.run(() => more(after)); }}>
              {tr('media.more')}
            </button>
          )}
        </>
      ) : null}
    </>
  );
}
