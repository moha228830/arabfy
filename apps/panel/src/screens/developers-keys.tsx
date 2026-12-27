// The API keys of a store (spec 18.12): the list, a new key with its permissions, and revoking one.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { ApiKey } from '../api/developers-api.ts';
import { named } from '../lib/i18n.ts';
import { KEY_RESOURCES } from '../lib/developers.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { SecretNotice } from './developers-secret.tsx';

function ScopeBoxes({ value, onChange }: { readonly value: readonly string[]; readonly onChange: (next: readonly string[]) => void }): ReactElement {
  const { lang, tr } = usePanel();
  const box = (scope: string, label: string): ReactElement => (
    <label className="check" htmlFor={`scope-${scope}`}>
      <input id={`scope-${scope}`} type="checkbox" checked={value.includes(scope)} onChange={(event) => onChange(event.target.checked ? [...value, scope] : value.filter((s) => s !== scope))} /> {label}
    </label>
  );
  return (
    <div>
      {KEY_RESOURCES.map((resource) => (
        <fieldset key={resource.name}>
          <legend>{named(lang, 'dev.resource.', resource.name)}</legend>
          <div className="checks">
            {box(`read_${resource.name}`, tr('dev.read'))}
            {resource.write ? box(`write_${resource.name}`, tr('dev.write')) : null}
          </div>
        </fieldset>
      ))}
    </div>
  );
}

function NewKey({ reload }: { readonly reload: () => void }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  const [name, setName] = useState('');
  const [expiry, setExpiry] = useState('');
  const [scopes, setScopes] = useState<readonly string[]>([]);
  const [token, setToken] = useState<string | undefined>(undefined);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    // The key lasts to the end of the day chosen.
    const expiresAt = expiry === '' ? undefined : new Date(`${expiry}T23:59:59`).toISOString();
    const made = await action.run(() => api.developers.createKey(store.id, { name: name.trim(), scopes, expiresAt }));
    if (made === undefined) return;
    setToken(made.token);
    setName('');
    setExpiry('');
    setScopes([]);
    reload();
  }

  return (
    <form className="card" onSubmit={(event) => void submit(event)}>
      <h3>{tr('dev.keys.new')}</h3>
      {token === undefined ? null : <SecretNotice id="new-token" label={tr('dev.secret.token')} value={token} onClose={() => setToken(undefined)} />}
      <div className="field">
        <label htmlFor="key-name">{tr('dev.keys.name')}</label>
        <input id="key-name" required maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="field">
        <label htmlFor="key-expiry">{tr('dev.keys.expiry')}</label>
        <input id="key-expiry" type="date" value={expiry} onChange={(event) => setExpiry(event.target.value)} />
      </div>
      <fieldset>
        <legend>{tr('dev.keys.scopes')}</legend>
        <p className="hint">{tr('dev.keys.never')}</p>
        <ScopeBoxes value={scopes} onChange={setScopes} />
      </fieldset>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('dev.keys.create')}
      </button>
    </form>
  );
}

function KeyRow({ apiKey, reload }: { readonly apiKey: ApiKey; readonly reload: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const day = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const when = (value: string | null, none: string): string => (value === null ? none : day.format(new Date(value)));
  async function revoke(): Promise<void> {
    if (!(await confirm.ask(tr('dev.revoke.confirm', { name: apiKey.name }), tr('dev.revoke')))) return;
    const done = await action.run(async () => {
      await api.developers.revokeKey(store.id, apiKey.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('dev.revoke.done'));
    reload();
  }
  return (
    <tr>
      {confirm.dialog}
      <td>{apiKey.name}</td>
      <td dir="ltr">arf_{apiKey.publicId}</td>
      <td dir="ltr">{apiKey.scopes.join(', ')}</td>
      <td>{when(apiKey.createdAt, '')}</td>
      <td>{when(apiKey.lastUsedAt, tr('dev.never_used'))}</td>
      <td>{when(apiKey.expiresAt, tr('dev.no_expiry'))}</td>
      <td>
        {apiKey.revokedAt === null ? (
          <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void revoke()}>
            {tr('dev.revoke')}
          </button>
        ) : (
          tr('dev.revoked')
        )}
        <ErrorNotice error={action.error} />
      </td>
    </tr>
  );
}

export function KeysSection(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.developers.keys(store.id), `keys:${store.id}`);
  return (
    <section>
      <h2>{tr('dev.keys.title')}</h2>
      <NewKey reload={loader.reload} />
      <Loaded loader={loader}>
        {({ keys }) =>
          keys.length === 0 ? (
            <p className="hint">{tr('dev.keys.empty')}</p>
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('dev.keys.table')}>
                <thead>
                  <tr>
                    {(['dev.col.name', 'dev.col.id', 'dev.col.scopes', 'dev.col.created', 'dev.col.used', 'dev.col.expiry', 'dev.col.actions'] as const).map((column) => (
                      <th key={column} scope="col">
                        {tr(column)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {keys.map((apiKey) => (
                    <KeyRow key={apiKey.id} apiKey={apiKey} reload={loader.reload} />
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </section>
  );
}
