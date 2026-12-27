// The invitation form of the staff screen: an e-mail, the groups to grant, and after it is sent the link once
// (so the owner can pass it on by hand when the mail could not go). The server counts open invitations against
// the plan's limit before it sends anything.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { InviteCreated } from '../api/staff-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { GroupBoxes, RoleBoxes } from './staff-groups.tsx';

function LinkNotice({ sent, onClose }: { readonly sent: InviteCreated; readonly onClose: () => void }): ReactElement {
  const { tr, notify } = usePanel();
  return (
    <div className="notice" role="status">
      <p>{sent.mailed ? tr('staff.invited', { email: sent.email }) : tr('staff.invited.notmailed')}</p>
      <label htmlFor="invite-link">{tr('staff.link.label')}</label>
      <input id="invite-link" type="text" readOnly dir="ltr" value={sent.link} onFocus={(event) => event.target.select()} />
      <p className="hint">{tr('staff.link.hint')}</p>
      <div className="actions">
        <button type="button" className="bordered" onClick={() => void globalThis.navigator.clipboard.writeText(sent.link).then(() => notify(tr('staff.link.copied')))}>
          {tr('staff.link.copy')}
        </button>
        <button type="button" className="bordered" onClick={onClose}>
          {tr('staff.link.close')}
        </button>
      </div>
    </div>
  );
}

export function InviteForm({ full, roles, reload }: { readonly full: boolean; readonly roles: readonly { readonly id: string; readonly name: string }[]; readonly reload: () => void }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  const [email, setEmail] = useState('');
  const [groups, setGroups] = useState<readonly string[]>([]);
  const [roleIds, setRoleIds] = useState<readonly string[]>([]);
  const [sent, setSent] = useState<InviteCreated | undefined>(undefined);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const created = await action.run(() => api.staff.invite(store.id, { email: email.trim(), groups, roleIds }));
    if (created === undefined) return;
    setSent(created);
    setEmail('');
    setGroups([]);
    setRoleIds([]);
    reload();
  }

  return (
    <form className="card" onSubmit={(event) => void submit(event)}>
      <h2>{tr('staff.invite.title')}</h2>
      <div className="field">
        <label htmlFor="invite-email">{tr('staff.invite.email')}</label>
        <input id="invite-email" type="email" dir="ltr" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <fieldset>
        <legend>{tr('staff.invite.groups')}</legend>
        <GroupBoxes value={groups} onChange={setGroups} prefix="invite" />
        <RoleBoxes roles={roles} value={roleIds} onChange={setRoleIds} prefix="invite" />
      </fieldset>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy || full}>
        {action.busy ? tr('staff.invite.sending') : tr('staff.invite.send')}
      </button>
      {sent === undefined ? null : <LinkNotice sent={sent} onClose={() => setSent(undefined)} />}
    </form>
  );
}
