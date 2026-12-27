// The team of a store (spec 3): who is in it and what each may do, the invitations still open, the form that
// sends one, and the owner's way to regroup or remove a member. The plan's staff limit is shown beside the form;
// the server stays the authority and refuses a full team all the same. Only the owner manages the team.
import { useState, type ReactElement } from 'react';
import type { Role, Team, TeamInvite, TeamMember } from '../api/staff-api.ts';
import { named } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { usageLevel } from '../lib/usage.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { InviteForm } from './staff-invite.tsx';
import { GroupBoxes, RoleBoxes } from './staff-groups.tsx';
import { Roles } from './staff-roles.tsx';

type Named = readonly { readonly id: string; readonly name: string }[];

function Groups({ groups, roleIds, roles }: { readonly groups: readonly string[]; readonly roleIds: readonly string[]; readonly roles: Named }): ReactElement {
  const { lang, tr } = usePanel();
  const names = [...groups.map((g) => named(lang, 'staff.group.', g)), ...roles.filter((r) => roleIds.includes(r.id)).map((r) => r.name)];
  return <>{names.length === 0 ? tr('staff.nogroup') : names.join(lang === 'ar' ? '، ' : ', ')}</>;
}

function MemberRow({ member, roles, reload }: { readonly member: TeamMember; readonly roles: Named; readonly reload: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<{ readonly groups: readonly string[]; readonly roleIds: readonly string[] } | undefined>(undefined);
  const name = member.email ?? member.accountId;

  async function save(chosen: { readonly groups: readonly string[]; readonly roleIds: readonly string[] }): Promise<void> {
    if ((await action.run(() => api.staff.setGroups(store.id, member.accountId, chosen.groups, chosen.roleIds))) === undefined) return;
    setEditing(undefined);
    notify(tr('staff.edit.saved'));
    reload();
  }
  async function remove(): Promise<void> {
    if (!(await confirm.ask(tr('staff.remove.confirm', { email: name })))) return;
    // An empty reply is success: run() answers undefined only on failure when the work returns a value.
    const done = await action.run(async () => { await api.staff.remove(store.id, member.accountId); return true; });
    if (done === undefined) return;
    notify(tr('staff.removed', { email: name }));
    reload();
  }

  return (
    <tr>
      {confirm.dialog}
      <td dir="ltr">{name}</td>
      <td>{member.role === 'owner' ? tr('staff.role.owner') : tr('staff.role.staff')}</td>
      <td>
        {editing === undefined ? (
          <Groups groups={member.groups} roleIds={member.roleIds} roles={roles} />
        ) : (
          <>
            <GroupBoxes value={editing.groups} onChange={(groups) => setEditing({ ...editing, groups })} prefix={`edit-${member.accountId}`} />
            <RoleBoxes roles={roles} value={editing.roleIds} onChange={(roleIds) => setEditing({ ...editing, roleIds })} prefix={`edit-${member.accountId}`} />
            <div className="actions">
              <button type="button" className="primary" disabled={action.busy} onClick={() => void save(editing)}>
                {tr('staff.edit.save')}
              </button>
              <button type="button" className="bordered" onClick={() => setEditing(undefined)}>
                {tr('staff.edit.cancel')}
              </button>
            </div>
          </>
        )}
        <ErrorNotice error={action.error} />
      </td>
      <td>
        <span className={member.mfa === true ? 'pill live' : 'pill'}>{member.mfa === true ? tr('team.mfa.on') : tr('team.mfa.off')}</span>
      </td>
      <td>
        {member.role === 'owner' || editing !== undefined ? null : (
          <div className="actions">
            <button type="button" className="bordered" onClick={() => setEditing({ groups: member.groups, roleIds: member.roleIds })}>
              {tr('staff.edit')}
            </button>
            <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
              {tr('staff.remove')}
            </button>
          </div>
        )}
      </td>
    </tr>
  );
}

function InviteRow({ invite, roles, reload }: { readonly invite: TeamInvite; readonly roles: Named; readonly reload: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' });
  async function revoke(): Promise<void> {
    if (!(await confirm.ask(tr('staff.revoke.confirm', { email: invite.email })))) return;
    const done = await action.run(async () => { await api.staff.revoke(store.id, invite.id); return true; });
    if (done === undefined) return;
    notify(tr('staff.revoked'));
    reload();
  }
  return (
    <tr>
      {confirm.dialog}
      <td dir="ltr">{invite.email}</td>
      <td>
        <Groups groups={invite.groups} roleIds={invite.roleIds} roles={roles} />
      </td>
      <td>{day.format(new Date(invite.expiresAt))}</td>
      <td>
        <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void revoke()}>
          {tr('staff.revoke')}
        </button>
        <ErrorNotice error={action.error} />
      </td>
    </tr>
  );
}

function RequireMfa({ required, reload }: { readonly required: boolean; readonly reload: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  async function set(next: boolean): Promise<void> {
    if ((await action.run(() => api.staff.setSecurity(store.id, next))) === undefined) return;
    notify(tr('team.mfa.saved'));
    reload();
  }
  return (
    <div className="card">
      <CheckField label={tr('team.mfa.require')} checked={required} disabled={action.busy} onChange={(next) => void set(next)} />
      <p className="hint">{tr('team.mfa.require.hint')}</p>
      <ErrorNotice error={action.error} />
    </div>
  );
}

function TeamView({ team, roles, reload }: { readonly team: Team; readonly roles: readonly Role[]; readonly reload: () => void }): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  const full = team.limit !== null && team.used >= team.limit;
  return (
    <>
      <div className="card">
        <p>{team.limit === null ? tr('staff.limit.unlimited', { used: team.used }) : tr('staff.limit', { used: team.used, limit: team.limit })}</p>
        {team.limit === null ? null : <progress max={Math.max(team.limit, 1)} value={Math.min(team.used, team.limit)} data-level={usageLevel(team.used, team.limit)} aria-label={tr('staff.limit', { used: team.used, limit: team.limit })} />}
        {full ? (
          <p className="notice warn">
            {tr('staff.limit.full')} <a href={hashOf({ screen: 'plan', storeId: store.id })}>{tr('staff.limit.plan')}</a>
          </p>
        ) : null}
      </div>
      <RequireMfa required={team.requireMfa} reload={reload} />
      <Roles roles={roles} reload={reload} />
      <InviteForm full={full} roles={roles} reload={reload} />
      <h2>{tr('staff.members.title')}</h2>
      <div className="table-wrap">
        <table aria-label={tr('staff.members.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('staff.col.email')}</th>
              <th scope="col">{tr('staff.col.role')}</th>
              <th scope="col">{tr('staff.col.groups')}</th>
              <th scope="col">{tr('team.mfa.col')}</th>
              <th scope="col">{tr('staff.col.actions')}</th>
            </tr>
          </thead>
          <tbody>
            {team.members.map((member) => (
              <MemberRow key={member.accountId} member={member} roles={roles} reload={reload} />
            ))}
          </tbody>
        </table>
      </div>
      <h2>{tr('staff.invites.title')}</h2>
      {team.invites.length === 0 ? (
        <p className="hint">{tr('staff.invites.empty')}</p>
      ) : (
        <div className="table-wrap">
          <table aria-label={tr('staff.invites.table')}>
            <thead>
              <tr>
                <th scope="col">{tr('staff.col.email')}</th>
                <th scope="col">{tr('staff.col.groups')}</th>
                <th scope="col">{tr('staff.invites.expires')}</th>
                <th scope="col">{tr('staff.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {team.invites.map((invite) => (
                <InviteRow key={invite.id} invite={invite} roles={roles} reload={reload} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

export function StaffScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(
    () => (store.role === 'owner' ? Promise.all([api.staff.team(store.id), api.staff.roles(store.id)]) : Promise.resolve(undefined)),
    `staff:${store.id}`,
  );
  return (
    <>
      <PageHead title={tr('staff.title')} />
      {store.role === 'owner' ? <p className="hint">{tr('staff.hint')}</p> : null}
      <Loaded loader={loader}>{(data) => (data === undefined ? <p className="notice">{tr('staff.owner_only')}</p> : <TeamView team={data[0]} roles={data[1]} reload={loader.reload} />)}</Loaded>
    </>
  );
}
