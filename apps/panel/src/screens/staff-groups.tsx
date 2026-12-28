// The check boxes of the permission groups and of the store's own roles, shared by the invitation form and the regrouping of a member.
import type { ReactElement } from 'react';
import { named } from '../lib/i18n.ts';
import { usePanel } from '../ui/context.tsx';

export const STAFF_GROUPS = ['catalog', 'orders', 'content', 'theme', 'settings', 'reports', 'marketing'] as const;

export function GroupBoxes({ value, onChange, prefix }: { readonly value: readonly string[]; readonly onChange: (next: readonly string[]) => void; readonly prefix: string }): ReactElement {
  const { lang } = usePanel();
  return (
    <div className="checks">
      {STAFF_GROUPS.map((group) => (
        <label key={group} htmlFor={`${prefix}-${group}`} className="check">
          <input
            id={`${prefix}-${group}`}
            type="checkbox"
            checked={value.includes(group)}
            onChange={(event) => onChange(event.target.checked ? [...value, group] : value.filter((g) => g !== group))}
          />{' '}
          {named(lang, 'staff.group.', group)}
        </label>
      ))}
    </div>
  );
}

export function RoleBoxes({ roles, value, onChange, prefix }: { readonly roles: readonly { readonly id: string; readonly name: string }[]; readonly value: readonly string[]; readonly onChange: (next: readonly string[]) => void; readonly prefix: string }): ReactElement | null {
  const { tr } = usePanel();
  if (roles.length === 0) return null;
  return (
    <div className="checks">
      <span>{tr('roles.custom')}:</span>
      {roles.map((role) => (
        <label key={role.id} htmlFor={`${prefix}-role-${role.id}`} className="check">
          <input
            id={`${prefix}-role-${role.id}`}
            type="checkbox"
            checked={value.includes(role.id)}
            onChange={(event) => onChange(event.target.checked ? [...value, role.id] : value.filter((r) => r !== role.id))}
          />{' '}
          {role.name}
        </label>
      ))}
    </div>
  );
}
