// «سجلّ النسخ» / Version history (spec 11.4.1): every version of the store's design, newest first, said in plain
// words by how it came to be, with the store's own clock, and which one is live and which is the working draft.
// «استعادة» makes a new working draft from an old version after a question that says it publishes nothing. It
// is refused while a build runs (the same banner as the screen) and while there are unsaved changes.
import { useEffect, useId, useRef, type KeyboardEvent, type ReactElement } from 'react';
import type { HistoryItem } from '../api/theme-editor-schemas.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { Banner } from './customize-banner.tsx';

type Tr = ReturnType<typeof usePanel>['tr'];

/** Who and how, in the words the merchant uses: «تعديل الذكاء»، «تعديلك»، «تعديل <اسم الموظف>»، «قالب جاهز»، «استعادة». */
export function byWords(tr: Tr, item: HistoryItem): string {
  if (item.source === 'ai') return tr('customize.history.by.ai');
  if (item.source === 'starter') return tr('customize.history.by.starter');
  if (item.source === 'restore') return tr('customize.history.by.restore');
  if (item.source === 'code') return tr('customize.history.by.code');
  if (item.mine) return tr('customize.history.by.me');
  if (item.actorKind === 'staff') return item.actorLabel === null ? tr('customize.history.by.staffUnnamed') : tr('customize.history.by.staff', { name: item.actorLabel });
  if (item.actorKind === 'owner') return tr('customize.history.by.owner');
  return tr('customize.history.by.platform');
}

function clockOf(lang: string, timeZone: string): Intl.DateTimeFormat {
  const options: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' };
  try {
    return new Intl.DateTimeFormat(lang, { ...options, timeZone });
  } catch {
    return new Intl.DateTimeFormat(lang, { ...options, timeZone: 'UTC' });
  }
}

/** A version that never passed the gate (or never finished) is not something to go back to. */
const RESTORABLE: ReadonlySet<HistoryItem['status']> = new Set(['passed', 'published', 'superseded']);

export interface HistoryProps {
  /** The version the editor is open on: the head, which a restore is held to. */
  readonly base: string;
  readonly locked: boolean;
  readonly canSave: boolean;
  /** Unsaved changes would be lost by a restore: it waits until they are saved or undone. */
  readonly dirty: boolean;
  readonly onClose: () => void;
  /** A draft was made from the old version: the screen opens on it. */
  readonly onRestored: () => void;
}

export function HistoryDrawer({ base, locked, canSave, dirty, onClose, onRestored }: HistoryProps): ReactElement {
  const { api, tr, lang, notify } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.themeEditor.history(store.id), `history:${store.id}:${base}`);
  const restoring = useAction();
  const asking = useConfirm();
  const titleId = useId();
  const close = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    close.current?.focus();
    return () => before?.focus();
  }, []);

  const restore = async (item: HistoryItem): Promise<void> => {
    if (!(await asking.ask(tr('customize.history.restore.ask'), tr('customize.history.restore.yes')))) return;
    const done = await restoring.run(() => api.themeEditor.restore(store.id, { versionId: item.id, base }));
    if (done === undefined) return;
    if (done.status === 'failed') {
      notify(tr('customize.history.restore.gate'));
      return;
    }
    notify(tr('customize.history.restore.done'));
    onRestored();
  };

  const keys = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key === 'Escape') onClose();
  };

  const whyNot = (item: HistoryItem): string | undefined => {
    if (!RESTORABLE.has(item.status)) return tr('customize.history.restore.unavailable');
    if (item.id === base) return tr('customize.history.restore.current');
    if (dirty) return tr('customize.history.restore.dirty');
    return undefined;
  };

  return (
    <>
      <div className="cz-drawer-backdrop" aria-hidden="true" onClick={onClose} />
      <aside className="cz-drawer" role="dialog" aria-modal="true" aria-labelledby={titleId} onKeyDown={keys}>
        <div className="cz-drawer-head">
          <h2 id={titleId}>{tr('customize.history.title')}</h2>
          <button ref={close} type="button" className="bordered" onClick={onClose}>
            {tr('customize.history.close')}
          </button>
        </div>
        <p className="hint">{tr('customize.history.hint')}</p>
        {locked ? <Banner title={tr('customize.locked.title')} body={tr('customize.locked.body')} /> : null}
        <ErrorNotice error={restoring.error} />
        <Loaded loader={loader}>
          {(data) => {
            const clock = clockOf(lang, data.timeZone);
            return data.items.length === 0 ? (
              <p className="hint">{tr('customize.history.empty')}</p>
            ) : (
              <ol className="cz-history">
                {data.items.map((item) => {
                  const when = clock.format(new Date(item.createdAt));
                  const reason = !canSave || locked ? undefined : whyNot(item);
                  return (
                    <li key={item.id} className="cz-history-item" data-version={item.id} data-source={item.source} data-status={item.status}>
                      <div className="cz-history-main">
                        <strong>{byWords(tr, item)}</strong>
                        <div className="cz-history-tags">
                          {item.live ? <span className="pill ok">{tr('customize.history.live')}</span> : null}
                          {item.working ? <span className="pill warn">{tr('customize.history.working')}</span> : null}
                          {item.status === 'failed' ? <span className="pill">{tr('customize.history.failed')}</span> : null}
                          {item.status === 'draft' ? <span className="pill">{tr('customize.history.unfinished')}</span> : null}
                        </div>
                        <time dateTime={item.createdAt}>{when}</time>
                        {item.summary === null ? null : <p className="cz-history-summary">{item.summary}</p>}
                      </div>
                      <button
                        type="button"
                        className="bordered"
                        aria-label={tr('customize.history.restore.label', { when })}
                        disabled={!canSave || locked || restoring.busy || whyNot(item) !== undefined}
                        title={locked ? tr('customize.locked.title') : reason}
                        onClick={() => void restore(item)}
                      >
                        {tr('customize.history.restore')}
                      </button>
                    </li>
                  );
                })}
              </ol>
            );
          }}
        </Loaded>
        {asking.dialog}
      </aside>
    </>
  );
}

