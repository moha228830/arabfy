// The store's activity log (spec 18.13): when, who, what and how it ended, newest first, filtered by who, kind of
// action, outcome and days (the store's own time zone). Older lines come one page at a time.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { ActivityChoices, ActivityEntry, ActivityPage, ActivityQuery } from '../api/activity-api.ts';
import { named } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

/** The kinds that are not people, as the filter offers them beside the team. */
const KINDS = ['ai_job', 'platform_admin', 'app', 'worker'] as const;
const OUTCOMES = ['ok', 'denied', 'failed'] as const;

function Who({ entry }: { readonly entry: ActivityEntry }): ReactElement {
  const { tr } = usePanel();
  const { kind, name, removed } = entry.actor;
  if (removed) return <>{tr('activity.actor.removed')}</>;
  if (name !== null) return <span dir="auto">{name}</span>;
  switch (kind) {
    case 'platform_admin':
      return <>{tr('activity.actor.platform_admin')}</>;
    case 'ai_job':
      return <>{tr('activity.actor.ai_job')}</>;
    case 'worker':
      return <>{tr('activity.actor.worker')}</>;
    case 'app':
      return <>{tr('activity.actor.app')}</>;
    case 'owner':
    case 'staff':
    case 'account':
      return <>{tr('activity.actor.person')}</>;
    default:
      return <>{tr('activity.actor.other', { kind })}</>;
  }
}

function Lines({ first, query }: { readonly first: ActivityPage; readonly query: ActivityQuery }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  const [older, setOlder] = useState<readonly ActivityEntry[]>([]);
  const [next, setNext] = useState(first.next);
  const stamp = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' });
  const entries = [...first.entries, ...older];

  async function more(): Promise<void> {
    if (next === null) return;
    const page = await action.run(() => api.activity.page(store.id, { ...query, cursor: next }));
    if (page === undefined) return;
    setOlder((was) => [...was, ...page.entries]);
    setNext(page.next);
  }

  if (entries.length === 0) return <p className="hint">{tr('activity.empty')}</p>;
  return (
    <>
      <div className="table-wrap">
        <table aria-label={tr('activity.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('activity.when')}</th>
              <th scope="col">{tr('activity.who')}</th>
              <th scope="col">{tr('activity.what')}</th>
              <th scope="col">{tr('activity.outcome')}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td>{stamp.format(new Date(entry.at))}</td>
                <td>
                  <Who entry={entry} />
                </td>
                <td>{entry.label[lang]}</td>
                <td>
                  <span className={entry.outcome === 'ok' ? 'pill live' : 'pill warn'}>{named(lang, 'activity.outcome.', entry.outcome)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNotice error={action.error} />
      {next === null ? null : (
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void more()}>
          {tr('activity.more')}
        </button>
      )}
    </>
  );
}

function Filters({ choices, onApply }: { readonly choices: ActivityChoices; readonly onApply: (query: ActivityQuery) => void }): ReactElement {
  const { lang, tr } = usePanel();
  const [who, setWho] = useState('');
  const [category, setCategory] = useState('');
  const [outcome, setOutcome] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  function submit(event: FormEvent): void {
    event.preventDefault();
    const [prefix, value] = who.split(':');
    onApply({
      actor: prefix === 'person' ? value : undefined,
      kind: prefix === 'kind' ? value : undefined,
      category: category === '' ? undefined : category,
      outcome: outcome === '' ? undefined : outcome,
      from: from === '' ? undefined : from,
      to: to === '' ? undefined : to,
    });
  }

  return (
    <form className="card" onSubmit={submit}>
      <SelectField label={tr('activity.who')} value={who} onChange={setWho}>
        <option value="">{tr('activity.who.all')}</option>
        {choices.people.map((p) => (
          <option key={p.id} value={`person:${p.id}`}>
            {p.name ?? p.id}
          </option>
        ))}
        {KINDS.map((kind) => (
          <option key={kind} value={`kind:${kind}`}>
            {named(lang, 'activity.actor.', kind)}
          </option>
        ))}
      </SelectField>
      <SelectField label={tr('activity.category')} value={category} onChange={setCategory}>
        <option value="">{tr('activity.category.all')}</option>
        {choices.categories.map((c) => (
          <option key={c} value={c}>
            {named(lang, 'activity.category.', c)}
          </option>
        ))}
      </SelectField>
      <SelectField label={tr('activity.outcome')} value={outcome} onChange={setOutcome}>
        <option value="">{tr('activity.outcome.all')}</option>
        {OUTCOMES.map((o) => (
          <option key={o} value={o}>
            {named(lang, 'activity.outcome.', o)}
          </option>
        ))}
      </SelectField>
      <TextField label={tr('activity.from')} type="date" value={from} onChange={setFrom} />
      <TextField label={tr('activity.to')} type="date" value={to} onChange={setTo} />
      <button type="submit" className="primary">
        {tr('activity.apply')}
      </button>
    </form>
  );
}

export function ActivityScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [query, setQuery] = useState<ActivityQuery>({});
  const choices = useLoad(() => api.activity.filters(store.id), `activity-filters:${store.id}`);
  const key = JSON.stringify(query);
  const first = useLoad(() => api.activity.page(store.id, query), `activity:${store.id}:${key}`);
  return (
    <>
      <PageHead title={tr('activity.title')} />
      <Loaded loader={choices}>{(data) => <Filters choices={data} onApply={setQuery} />}</Loaded>
      <Loaded loader={first}>{(page) => <Lines key={key} first={page} query={query} />}</Loaded>
    </>
  );
}
