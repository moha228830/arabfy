// The live preview beside the form (spec 13.4, 11.4.1): the working draft on the store's real data, in a frame
// of the preview host, as it was at the last save. Desktop or phone width. A new version means a new address, so
// the frame reloads after every save; the person can also refresh it or open it in a window.
import { useEffect, useState, type ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { Loading } from '../ui/parts.tsx';

/** Where on the store each page of the theme is seen. Pages that need an item (a product) start at the store's front. */
const PATHS: Readonly<Record<string, string>> = { index: '/', cart: '/cart', collection: '/collections/all', 'list-collections': '/collections', search: '/search', '404': '/not-found-page' };

export function previewPath(template: string): string {
  return PATHS[template] ?? '/';
}

export interface PreviewState {
  readonly origin: string | undefined;
}

export function PreviewPane({ versionId, template, onOrigin }: { readonly versionId: string; readonly template: string; readonly onOrigin: (origin: string | undefined) => void }): ReactElement {
  const { api, tr, lang } = usePanel();
  const store = useStore();
  const [origin, setOrigin] = useState<string | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [round, setRound] = useState(0);
  const [device, setDevice] = useState<'desktop' | 'mobile'>('desktop');

  useEffect(() => {
    let current = true;
    setFailed(false);
    api.themeEditor.preview(store.id, versionId).then(
      (address) => {
        if (!current) return;
        setOrigin(address.origin);
        onOrigin(address.origin);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [api, store.id, versionId, round, onOrigin]);

  const src = origin === undefined ? undefined : `${origin}${previewPath(template)}?lang=${lang}`;
  return (
    <section className="cz-preview" aria-label={tr('customize.preview')}>
      <div className="cz-preview-bar">
        <strong>{tr('customize.preview')}</strong>
        <div className="cz-devices" role="group" aria-label={tr('customize.preview.device')}>
          {(['desktop', 'mobile'] as const).map((kind) => (
            <button key={kind} type="button" className="bordered" aria-pressed={device === kind} onClick={() => setDevice(kind)}>
              {tr(kind === 'desktop' ? 'customize.preview.desktop' : 'customize.preview.mobile')}
            </button>
          ))}
        </div>
        <div className="spacer" />
        <button type="button" className="bordered" onClick={() => setRound((n) => n + 1)}>
          {tr('customize.preview.reload')}
        </button>
        {src === undefined ? null : (
          <a className="btn bordered" href={src} target="_blank" rel="noopener noreferrer">
            {tr('customize.preview.open')}
          </a>
        )}
      </div>
      <p className="hint">{tr('customize.preview.hint')}</p>
      {failed ? (
        <p className="notice error" role="alert">
          {tr('customize.preview.failed')}
        </p>
      ) : src === undefined ? (
        <Loading />
      ) : (
        <div className={`cz-stage ${device}`} data-device={device}>
          <iframe key={`${versionId}:${String(round)}:${template}`} title={tr('customize.preview.frame')} src={src} referrerPolicy="no-referrer" sandbox="allow-scripts allow-same-origin allow-forms allow-popups" />
        </div>
      )}
    </section>
  );
}
