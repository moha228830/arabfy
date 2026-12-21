// The console: asks who is signed in, shows the sign-in when nobody is, and otherwise the frame with the
// section the address names. Arabic and English, the page direction follows the language.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { createHttp } from './http.ts';
import { ConsoleContext, readLanguage, t, writeLanguage, type Lang } from './i18n.ts';
import { Me } from './schemas.ts';
import { LoginScreen } from './screens/login.tsx';
import { AuditScreen } from './screens/audit.tsx';
import { MetricsScreen } from './screens/metrics.tsx';
import { AllowlistScreen, HealthScreen, JobsScreen, RequestsScreen } from './screens/ops.tsx';
import { StoreScreen, StoresScreen } from './screens/stores.tsx';
import type { Key } from './strings.ts';
import { Loading } from './ui.tsx';

const SECTIONS = [
  { path: 'stores', label: 'nav.stores' },
  { path: 'requests', label: 'nav.requests' },
  { path: 'allowlist', label: 'nav.allowlist' },
  { path: 'jobs', label: 'nav.jobs' },
  { path: 'metrics', label: 'nav.metrics' },
  { path: 'audit', label: 'nav.audit' },
  { path: 'health', label: 'nav.health' },
] as const satisfies readonly { readonly path: string; readonly label: Key }[];

function useHash(): string {
  const [hash, setHash] = useState(globalThis.location.hash);
  useEffect(() => {
    const on = (): void => setHash(globalThis.location.hash);
    globalThis.addEventListener('hashchange', on);
    return () => globalThis.removeEventListener('hashchange', on);
  }, []);
  return hash.replace(/^#\/?/u, '');
}

type Session = 'asking' | 'in' | 'out' | 'expired';

export function App(): ReactElement {
  const [lang, setLangState] = useState<Lang>(readLanguage);
  const [session, setSession] = useState<Session>('asking');
  const [message, setMessage] = useState<string | undefined>(undefined);
  const langRef = useRef(lang);
  langRef.current = lang;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hash = useHash();

  const http = useMemo(() => createHttp(() => langRef.current, () => setSession((was) => (was === 'in' ? 'expired' : was))), []);
  const setLang = useCallback((next: Lang) => {
    writeLanguage(next);
    setLangState(next);
  }, []);
  const notify = useCallback((text: string) => {
    setMessage(text);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(undefined), 5000);
  }, []);
  const check = useCallback(() => {
    http.get('/v1/admin/me', Me).then(
      () => setSession('in'),
      () => setSession('out'),
    );
  }, [http]);
  useEffect(check, [check]);
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.title = t(lang, 'brand');
  }, [lang]);

  const value = useMemo(() => ({ http, lang, setLang, notify, tr: (key: Key, gaps?: Readonly<Record<string, string | number>>) => t(lang, key, gaps) }), [http, lang, setLang, notify]);
  const other: Lang = lang === 'ar' ? 'en' : 'ar';
  const [section = 'stores', id] = hash.split('/');
  const signOut = (): void => {
    void http.do('POST', '/v1/admin/logout', {}).finally(() => setSession('out'));
  };

  let body: ReactElement;
  if (session === 'asking') body = <Loading />;
  else if (session !== 'in') body = <LoginScreen expired={session === 'expired'} onDone={check} />;
  else if (section === 'stores' && id !== undefined && id !== '') body = <StoreScreen key={id} storeId={id} />;
  else if (section === 'requests') body = <RequestsScreen />;
  else if (section === 'allowlist') body = <AllowlistScreen />;
  else if (section === 'jobs') body = <JobsScreen />;
  else if (section === 'metrics') body = <MetricsScreen />;
  else if (section === 'audit') body = <AuditScreen key={id ?? ''} storeId={id === undefined || id === '' ? undefined : id} />;
  else if (section === 'health') body = <HealthScreen />;
  else body = <StoresScreen />;

  return (
    <ConsoleContext.Provider value={value}>
      <a className="skip" href="#main">
        {value.tr('skip')}
      </a>
      <header className="topbar">
        <span className="brand">
          <span className="brand-mark" aria-hidden="true">
            A
          </span>
          <span>{value.tr('brand')}</span>
        </span>
        <div className="spacer" />
        <button type="button" className="bordered" aria-label={value.tr('language')} lang={other} onClick={() => setLang(other)}>
          {other === 'ar' ? 'العربية' : 'English'}
        </button>
        {session === 'in' ? (
          <button type="button" className="bordered" onClick={signOut}>
            {value.tr('signout')}
          </button>
        ) : null}
      </header>
      <div className={session === 'in' ? 'shell' : 'shell no-nav'}>
        {session === 'in' ? (
          <nav className="nav" aria-label={value.tr('nav.label')}>
            {SECTIONS.map((s) => (
              <a key={s.path} href={`#/${s.path}`} {...(section === s.path ? { 'aria-current': 'page' as const } : {})}>
                {value.tr(s.label)}
              </a>
            ))}
          </nav>
        ) : null}
        <main id="main" tabIndex={-1}>
          {body}
        </main>
      </div>
      <div role="status" aria-live="polite">
        {message === undefined ? null : <div className="toast">{message}</div>}
      </div>
    </ConsoleContext.Provider>
  );
}
