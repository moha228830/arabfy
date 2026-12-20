// Choosing a picture for a product: the pictures of the store's media library that the product does not have
// yet, each one a button that attaches it, and an upload that is attached the moment it is stored. The numbers
// are the ones the media area gives the same pictures.
import { useCallback, useEffect, useState, type ChangeEvent, type ReactElement } from 'react';
import type { MediaItem, ProductImage } from '../api/schemas.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loading, LoadFailed } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const PAGE = 48;

type State = { readonly state: 'loading' } | { readonly state: 'error'; readonly error: unknown } | { readonly state: 'ready'; readonly items: readonly MediaItem[]; readonly next: string | undefined };

interface Props {
  readonly attached: readonly ProductImage[];
  readonly full: boolean;
  /** A change of the product is under way: nothing else is sent. */
  readonly busy: boolean;
  /** Attaches a file of the library; true when it is attached. */
  readonly onAttach: (mediaId: string) => Promise<boolean>;
}

export function PictureLibrary({ attached, full, busy, onAttach }: Props): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [view, setView] = useState<State>({ state: 'loading' });
  const [round, setRound] = useState(0);
  const upload = useAction();
  const more = useAction();

  useEffect(() => {
    let current = true;
    api.media.list(store.id, { limit: PAGE }).then(
      (page) => current && setView({ state: 'ready', items: page.items, next: page.next }),
      (error: unknown) => current && setView({ state: 'error', error }),
    );
    return () => {
      current = false;
    };
  }, [api, store.id, round]);

  const loadMore = useCallback(
    async (after: string): Promise<void> => {
      const page = await api.media.list(store.id, { limit: PAGE, after });
      setView((was) => (was.state === 'ready' ? { state: 'ready', items: [...was.items, ...page.items], next: page.next } : was));
    },
    [api, store.id],
  );

  async function choose(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const input = event.target;
    const file = input.files?.[0];
    if (file === undefined) return;
    const stored = await upload.run(async () => api.media.upload(store.id, { bytes: new Uint8Array(await file.arrayBuffer()), filename: file.name, contentType: file.type }));
    input.value = '';
    if (stored === undefined) return;
    await onAttach(stored.id);
    setRound((n) => n + 1);
  }

  const used = new Set(attached.map((image) => image.mediaId));
  return (
    <div>
      <h3>{tr('product.images.add')}</h3>
      {full ? <p className="hint">{tr('product.images.full')}</p> : null}
      <div className="field">
        <label htmlFor="product-image-file">{tr('product.images.upload')}</label>
        <input id="product-image-file" type="file" accept="image/*" disabled={upload.busy || busy || full} onChange={(event) => void choose(event)} />
      </div>
      <ErrorNotice error={upload.error} />
      {view.state === 'loading' ? <Loading /> : null}
      {view.state === 'error' ? <LoadFailed error={view.error} onRetry={() => setRound((n) => n + 1)} /> : null}
      {view.state === 'ready' ? (
        <>
          <ul className="media-grid" aria-label={tr('product.images.library')}>
            {view.items.flatMap((item, index) =>
              item.kind !== 'image' || used.has(item.id)
                ? []
                : [
                    <li key={item.id}>
                      <button type="button" className="pick" disabled={busy || full} aria-label={tr('product.images.attach', { n: index + 1 })} onClick={() => void onAttach(item.id)}>
                        <img src={item.url} alt={tr('media.picture', { n: index + 1 })} loading="lazy" />
                      </button>
                    </li>,
                  ],
            )}
          </ul>
          {view.items.length === 0 ? <p className="hint">{tr('product.images.library.empty')}</p> : null}
          <ErrorNotice error={more.error} />
          {view.next === undefined ? null : (
            <button type="button" className="bordered" disabled={more.busy} onClick={() => { const after = view.next; if (after !== undefined) void more.run(() => loadMore(after)); }}>
              {tr('media.more')}
            </button>
          )}
        </>
      ) : null}
    </div>
  );
}
