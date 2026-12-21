// The page a staff invitation links to (spec 3): it names the store and what is offered, and one button accepts.
// Someone not signed in is sent to the page to sign in or sign up first (the sign-up flow stays the page's) and
// then opens the link again; the invitation is bound to the e-mail it was sent to and the server checks that.
import { useState, type ReactElement } from 'react';
import { named } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { readEntryToken, readToken } from '../lib/session.ts';
import { usePanel } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function InviteScreen({ token }: { readonly token: string }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const loader = useLoad(() => api.staff.preview(token), `invite:${token}`);
  const action = useAction();
  const [accepted, setAccepted] = useState(false);
  const stamp = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });

  async function accept(): Promise<void> {
    const joined = await action.run(() => api.staff.accept(token));
    if (joined === undefined) return;
    setAccepted(true);
    notify(tr('invite.accepted'));
    globalThis.location.hash = hashOf({ screen: 'home', storeId: joined.storeId });
    globalThis.location.reload();
  }

  return (
    <>
      <PageHead title={tr('invite.title')} />
      <Loaded loader={loader}>
        {(invite) => (
          <div className="card">
            <p>{tr('invite.body', { store: invite.storeName, groups: invite.groups.length === 0 ? tr('staff.nogroup') : invite.groups.map((g) => named(lang, 'staff.group.', g)).join('، ') })}</p>
            <p dir="auto">{tr('invite.for', { email: invite.email })}</p>
            <p className="hint">{tr('invite.expires', { date: stamp.format(new Date(invite.expiresAt)) })}</p>
            <ErrorNotice error={action.error} />
            <button type="button" className="primary" disabled={action.busy || accepted} onClick={() => void accept()}>
              {action.busy ? tr('invite.accepting') : tr('invite.accept')}
            </button>
          </div>
        )}
      </Loaded>
    </>
  );
}

/** Shown in place of the invitation when nobody is signed in: the panel never signs anyone in itself. */
export function InviteSignIn(): ReactElement {
  const { tr } = usePanel();
  return (
    <Empty title={tr('invite.signin.title')} hint={tr('invite.signin.body')}>
      <p>
        <a className="btn primary" href="/">
          {tr('invite.signin.link')}
        </a>
      </p>
    </Empty>
  );
}

export const hasSession = (): boolean => (readEntryToken(globalThis.sessionStorage) ?? readToken(globalThis.localStorage)) !== undefined;
