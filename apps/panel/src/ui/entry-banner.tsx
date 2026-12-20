// The band shown for the whole time the platform team is inside a store (UI-9): it is drawn as long as
// this tab holds an entry token, whatever the server last said, so it can never be missing while access
// lasts. It asks the server when the entry ends, and when the entry is over it says so and drops the token.
import { useEffect, useState, type ReactElement } from 'react';
import { clearEntryToken, readEntryToken } from '../lib/session.ts';
import { usePanel } from './context.tsx';
import { useLoad } from './use-load.ts';

export function EntryBanner(): ReactElement | null {
  const { api, lang, tr } = usePanel();
  const [token, setToken] = useState(() => readEntryToken(globalThis.sessionStorage));
  const state = useLoad(() => (token === undefined ? Promise.reject(new Error('no entry')) : api.account.adminEntry()), `entry:${String(token !== undefined)}`);
  const ended = state.load.state === 'error' || (state.load.state === 'ready' && !state.load.data.active);
  useEffect(() => {
    if (ended) clearEntryToken(globalThis.sessionStorage);
  }, [ended]);
  if (token === undefined) return null;
  const until = state.load.state === 'ready' ? state.load.data.expiresAt : undefined;
  const leave = (): void => {
    clearEntryToken(globalThis.sessionStorage);
    setToken(undefined);
    globalThis.location.reload();
  };
  return (
    <div className="entry-banner" role="status" aria-live="polite" data-entry={ended ? 'ended' : 'live'}>
      <strong>{ended ? tr('entry.expired') : tr('entry.banner')}</strong>
      {until === undefined || ended ? null : <span>{tr('entry.until', { time: new Date(until).toLocaleTimeString(lang === 'ar' ? 'ar' : 'en') })}</span>}
      {state.load.state === 'loading' ? <span>{tr('entry.checking')}</span> : null}
      <div className="spacer" />
      <button type="button" className="bordered" onClick={leave}>
        {tr('entry.leave')}
      </button>
    </div>
  );
}
