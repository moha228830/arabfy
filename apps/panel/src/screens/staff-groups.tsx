// The check boxes of the permission groups, shared by the invitation form and the regrouping of a member.
import type { ReactElement } from 'react';
import { named } from '../lib/i18n.ts';
import { usePanel } from '../ui/context.tsx';

export const STAFF_GROUPS = ['catalog', 'orders', 'content', 'theme', 'settings', 'reports'] as const;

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
