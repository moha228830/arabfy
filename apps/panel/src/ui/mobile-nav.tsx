// The panel's navigation on a phone (spec 13.6, audit item 18): the sidebar is too wide for a narrow screen and a
// row of links that scrolls sideways hides most of them, so there is a bar at the bottom with the four sections used
// all day and a fifth button that opens a menu with every section. Shown by the style sheet below 64rem; on a wide
// screen the sidebar does this work and these elements are not drawn at all.
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { usePanel } from './context.tsx';

export interface NavEntry {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
  /** Draws a count beside the label (the unread notices). */
  readonly count?: number | undefined;
  readonly soon?: string | undefined;
}

interface Props {
  readonly storeName: string;
  /** The four sections of the bar, in order. */
  readonly bar: readonly NavEntry[];
  /** Every section, for the menu. */
  readonly all: readonly NavEntry[];
}

function Count({ count }: { readonly count: number | undefined }): ReactElement | null {
  const { tr } = usePanel();
  return count === undefined || count <= 0 ? null : (
    <span className="count" aria-label={tr('notices.unread', { count })}>
      {count}
    </span>
  );
}

export function MobileNav({ storeName, bar, all }: Props): ReactElement {
  const { tr } = usePanel();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const first = useRef<HTMLAnchorElement>(null);

  // Escape closes it, and so does going anywhere: the menu is only a way to choose where.
  useEffect(() => {
    if (!open) return undefined;
    first.current?.focus();
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false);
    };
    const onHash = (): void => setOpen(false);
    globalThis.addEventListener('keydown', onKey);
    globalThis.addEventListener('hashchange', onHash);
    return () => {
      globalThis.removeEventListener('keydown', onKey);
      globalThis.removeEventListener('hashchange', onHash);
      opener.current?.focus();
    };
  }, [open]);

  const inMenu = !bar.some((entry) => entry.current) && all.some((entry) => entry.current);
  return (
    <>
      <nav className="mobile-nav" aria-label={tr('nav.quick')}>
        {bar.map((entry) => (
          <a key={entry.key} href={entry.href} {...(entry.current ? { 'aria-current': 'page' as const } : {})}>
            <span>{entry.label}</span>
            <Count count={entry.count} />
          </a>
        ))}
        <button ref={opener} type="button" aria-expanded={open || inMenu} aria-controls="menu-drawer" aria-haspopup="dialog" onClick={() => setOpen((was) => !was)}>
          <span>{tr('nav.more')}</span>
        </button>
      </nav>
      {open ? (
        <>
          <button type="button" className="menu-backdrop" tabIndex={-1} aria-label={tr('nav.close')} onClick={() => setOpen(false)} />
          <div id="menu-drawer" className="menu-drawer" role="dialog" aria-modal="true" aria-label={tr('nav.all')}>
            <button type="button" className="bordered close" onClick={() => setOpen(false)}>
              {tr('nav.close')}
            </button>
            <div className="store-name">{storeName}</div>
            {all.map((entry, index) => (
              <a key={entry.key} ref={index === 0 ? first : undefined} href={entry.href} {...(entry.current ? { 'aria-current': 'page' as const } : {})}>
                {entry.label}
                <Count count={entry.count} />
                {entry.soon === undefined ? null : <span className="soon">{entry.soon}</span>}
              </a>
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}
