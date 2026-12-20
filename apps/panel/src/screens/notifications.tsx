// The merchant's notices (spec 14): unread first, one to mark read, all to mark read, and a button for the
// next page. Marking asks the server first and draws what it did; the frame's badge is asked again after.
import { useCallback, useEffect, useState, type ReactElement } from 'react';
import type { NoticePage, NoticeView } from '../api/account-schemas.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const PAGE = 30;

/** Unread first, each group newest first (the server already sends them newest first). */
const unreadFirst = (items: readonly NoticeView[]): NoticeView[] => [...items.filter((n) => n.readAt === null), ...items.filter((n) => n.readAt !== null)];

function List({ first }: { readonly first: NoticePage }): ReactElement {
  const { api, lang, tr, notify, refreshUnread } = usePanel();
  const store = useStore();
  const [items, setItems] = useState<readonly NoticeView[]>(first.items);
  const [cursor, setCursor] = useState<string | null>(first.nextCursor);
  const [unread, setUnread] = useState(first.unread);
  const action = useAction();

  useEffect(() => {
    setItems(first.items);
    setCursor(first.nextCursor);
    setUnread(first.unread);
  }, [first]);

  const stamp = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const mark = useCallback(
    async (ids?: readonly string[]): Promise<void> => {
      const done = await action.run(() => api.notifications.markRead(store.id, ids));
      if (done === undefined) return;
      const now = new Date().toISOString();
      setItems((was) => was.map((n) => (ids === undefined || ids.includes(n.id) ? { ...n, readAt: n.readAt ?? now } : n)));
      setUnread((was) => (ids === undefined ? 0 : Math.max(0, was - done.updated)));
      refreshUnread?.();
      if (ids === undefined) notify(tr('notices.marked'));
    },
    [action, api, store.id, refreshUnread, notify, tr],
  );
  const more = async (): Promise<void> => {
    if (cursor === null) return;
    const next = await action.run(() => api.notifications.list(store.id, { limit: PAGE, cursor }));
    if (next === undefined) return;
    setItems((was) => [...was, ...next.items]);
    setCursor(next.nextCursor);
    setUnread(next.unread);
  };

  if (items.length === 0) return <Empty title={tr('notices.empty')} hint={tr('notices.empty.hint')} />;
  return (
    <>
      <div className="notice-bar">
        <span role="status" data-unread={unread}>
          {unread === 0 ? tr('notices.allRead') : tr('notices.unread', { count: unread })}
        </span>
        <div className="spacer" />
        <button type="button" className="bordered" disabled={action.busy || unread === 0} onClick={() => void mark()}>
          {tr('notices.markAll')}
        </button>
      </div>
      <ErrorNotice error={action.error} />
      <ul className="notice-list" aria-label={tr('notices.title')}>
        {unreadFirst(items).map((n) => (
          <li key={n.id} className={n.readAt === null ? 'notice-item unread' : 'notice-item'} data-read={n.readAt === null ? 'no' : 'yes'}>
            <div className="notice-text">
              <p>
                {n.readAt === null ? <span className="pill live">{tr('notices.new')}</span> : null} {n.message}
              </p>
              <time className="hint" dateTime={n.createdAt}>
                {stamp.format(new Date(n.createdAt))}
              </time>
            </div>
            {n.readAt === null ? (
              <button type="button" className="bordered" disabled={action.busy} onClick={() => void mark([n.id])}>
                {tr('notices.mark')}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {cursor === null ? null : (
        <div className="actions">
          <button type="button" className="bordered" disabled={action.busy} onClick={() => void more()}>
            {tr('notices.more')}
          </button>
        </div>
      )}
    </>
  );
}

export function NotificationsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.notifications.list(store.id, { limit: PAGE }), `notices:${store.id}`);
  return (
    <>
      <PageHead title={tr('notices.title')} />
      <Loaded loader={loader}>{(first) => <List first={first} />}</Loaded>
    </>
  );
}
