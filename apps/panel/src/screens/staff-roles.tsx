// The merchant's own roles (spec 18.13): list, create, edit and delete. A role picks, per resource, viewing and changing;
// changing includes viewing. Managing the team and payment settings are never offered: they stay the owner's.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Role } from '../api/staff-api.ts';
import { named } from '../lib/i18n.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

const BOTH = ['products', 'inventory', 'content', 'themes', 'orders', 'customers', 'settings', 'studio', 'traffic'] as const;
const READ_ONLY = ['reports', 'activity'] as const;

function ScopeBoxes({ value, onChange }: { readonly value: readonly string[]; readonly onChange: (next: readonly string[]) => void }): ReactElement {
  const { lang, tr } = usePanel();
  const box = (scope: string, label: string, locked: boolean): ReactElement => (
    <label key={scope} className="check">
      <input
        type="checkbox"
        checked={value.includes(scope) || locked}
        disabled={locked}
        onChange={(event) => onChange(event.target.checked ? [...value, scope] : value.filter((s) => s !== scope))}
      />{' '}
      {label}
    </label>
  );
  return (
    <div>
      {BOTH.map((resource) => (
        <fieldset key={resource}>
          <legend>{named(lang, 'roles.resource.', resource)}</legend>
          {box(`read_${resource}`, tr('roles.read'), value.includes(`write_${resource}`))}
          {box(`write_${resource}`, tr('roles.write'), false)}
        </fieldset>
      ))}
      {READ_ONLY.map((resource) => (
        <fieldset key={resource}>
          <legend>{named(lang, 'roles.resource.', resource)}</legend>
          {box(`read_${resource}`, tr('roles.read'), false)}
        </fieldset>
      ))}
    </div>
  );
}

function RoleForm({ role, onSaved, onCancel }: { readonly role: Role | undefined; readonly onSaved: () => void; readonly onCancel: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [name, setName] = useState(role?.name ?? '');
  const [scopes, setScopes] = useState<readonly string[]>(role?.scopes ?? []);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const body = { name, scopes };
    const saved = await action.run(() => (role === undefined ? api.staff.createRole(store.id, body) : api.staff.updateRole(store.id, role.id, body)));
    if (saved === undefined) return;
    notify(tr('roles.saved'));
    onSaved();
  }

  return (
    <form className="card" aria-label={role === undefined ? tr('roles.new') : role.name} onSubmit={(event) => void submit(event)}>
      <TextField label={tr('roles.name')} value={name} onChange={setName} required maxLength={40} />
      <ScopeBoxes value={scopes} onChange={setScopes} />
      <ErrorNotice error={action.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={action.busy || name.trim() === '' || scopes.length === 0}>
          {role === undefined ? tr('roles.create') : tr('roles.save')}
        </button>
        <button type="button" className="bordered" onClick={onCancel}>
          {tr('staff.edit.cancel')}
        </button>
      </div>
    </form>
  );
}

function scopeText(role: Role, lang: 'ar' | 'en', read: string, write: string): string {
  const resources = [...BOTH, ...READ_ONLY].filter((r) => role.scopes.includes(`read_${r}`) || role.scopes.includes(`write_${r}`));
  return resources.map((r) => `${named(lang, 'roles.resource.', r)}: ${role.scopes.includes(`write_${r}`) ? write : read}`).join(lang === 'ar' ? '، ' : ', ');
}

export function Roles({ roles, reload }: { readonly roles: readonly Role[]; readonly reload: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<Role | 'new' | undefined>(undefined);

  async function remove(role: Role): Promise<void> {
    if (!(await confirm.ask(tr('roles.delete.confirm', { name: role.name })))) return;
    const done = await action.run(async () => { await api.staff.deleteRole(store.id, role.id); return true; });
    if (done === undefined) return;
    notify(tr('roles.deleted'));
    reload();
  }
  const close = (): void => setEditing(undefined);

  return (
    <section>
      {confirm.dialog}
      <h2>{tr('roles.title')}</h2>
      <p className="hint">{tr('roles.hint')}</p>
      {roles.length === 0 ? (
        <p className="hint">{tr('roles.empty')}</p>
      ) : (
        <div className="table-wrap">
          <table aria-label={tr('roles.table')}>
            <thead>
              <tr>
                <th scope="col">{tr('roles.col.name')}</th>
                <th scope="col">{tr('roles.col.scopes')}</th>
                <th scope="col">{tr('staff.col.actions')}</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((role) => (
                <tr key={role.id}>
                  <td>{role.name}</td>
                  <td>{scopeText(role, lang, tr('roles.read'), tr('roles.write'))}</td>
                  <td>
                    <div className="actions">
                      <button type="button" className="bordered" onClick={() => setEditing(role)}>
                        {tr('roles.edit')}
                      </button>
                      <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove(role)}>
                        {tr('roles.delete')}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ErrorNotice error={action.error} />
      {editing === undefined ? (
        <button type="button" className="bordered" onClick={() => setEditing('new')}>
          {tr('roles.new')}
        </button>
      ) : (
        <RoleForm
          key={editing === 'new' ? 'new' : editing.id}
          role={editing === 'new' ? undefined : editing}
          onCancel={close}
          onSaved={() => {
            close();
            reload();
          }}
        />
      )}
    </section>
  );
}
