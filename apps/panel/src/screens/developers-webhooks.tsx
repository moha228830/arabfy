// The webhook addresses of a store (spec 18.12): add one, choose its events, rotate its secret, switch it on or off, send
// a test, and read its delivery log.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { Endpoint } from '../api/developers-api.ts';
import { WEBHOOK_TOPICS } from '../lib/developers.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { DeliveryLog } from './developers-log.tsx';
import { SecretNotice } from './developers-secret.tsx';

const EXAMPLE = `const given = req.headers['arabfy-webhook-signature'].split(',');
const ts = req.headers['arabfy-webhook-timestamp'];
const expected = 'v1=' + crypto.createHmac('sha256', SECRET).update(ts + '.' + rawBody).digest('hex');
const fresh = Math.abs(Date.now() / 1000 - Number(ts)) <= 300;
const ok = fresh && given.some((g) => g.length === expected.length &&
  crypto.timingSafeEqual(Buffer.from(g), Buffer.from(expected)));`;

function TopicBoxes({ value, onChange, prefix }: { readonly value: readonly string[]; readonly onChange: (next: readonly string[]) => void; readonly prefix: string }): ReactElement {
  const { tr } = usePanel();
  return (
    <div className="checks">
      {WEBHOOK_TOPICS.map((topic) => (
        <label key={topic} className="check" htmlFor={`${prefix}-${topic}`}>
          <input id={`${prefix}-${topic}`} type="checkbox" checked={value.includes(topic)} onChange={(event) => onChange(event.target.checked ? [...value, topic] : value.filter((t) => t !== topic))} /> {tr(`dev.topic.${topic}`)}{' '}
          <code lang="en" dir="ltr">{topic}</code>
        </label>
      ))}
    </div>
  );
}

function NewEndpoint({ reload }: { readonly reload: () => void }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  const [url, setUrl] = useState('');
  const [topics, setTopics] = useState<readonly string[]>([]);
  const [secret, setSecret] = useState<string | undefined>(undefined);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const made = await action.run(() => api.developers.addEndpoint(store.id, { url: url.trim(), topics }));
    if (made === undefined) return;
    setSecret(made.secret);
    setUrl('');
    setTopics([]);
    reload();
  }

  return (
    <form className="card" onSubmit={(event) => void submit(event)}>
      <h3>{tr('dev.hooks.new')}</h3>
      {secret === undefined ? null : <SecretNotice id="new-secret" label={tr('dev.secret.signing')} value={secret} onClose={() => setSecret(undefined)} />}
      <div className="field">
        <label htmlFor="hook-url">{tr('dev.hooks.url')}</label>
        <input id="hook-url" type="url" dir="ltr" required value={url} onChange={(event) => setUrl(event.target.value)} />
      </div>
      <fieldset>
        <legend>{tr('dev.hooks.topics')}</legend>
        <TopicBoxes value={topics} onChange={setTopics} prefix="new" />
      </fieldset>
      <ErrorNotice error={action.error} />
      <button type="submit" className="primary" disabled={action.busy}>
        {tr('dev.hooks.add')}
      </button>
    </form>
  );
}

function EndpointCard({ endpoint, reload }: { readonly endpoint: Endpoint; readonly reload: () => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [editing, setEditing] = useState<readonly string[] | undefined>(undefined);
  const [secret, setSecret] = useState<string | undefined>(undefined);
  const [log, setLog] = useState(false);
  const [sent, setSent] = useState(0);

  async function toggle(): Promise<void> {
    if ((await action.run(() => api.developers.updateEndpoint(store.id, endpoint.id, { enabled: !endpoint.enabled }))) !== undefined) reload();
  }
  async function save(topics: readonly string[]): Promise<void> {
    if ((await action.run(() => api.developers.updateEndpoint(store.id, endpoint.id, { topics }))) === undefined) return;
    setEditing(undefined);
    reload();
  }
  async function rotate(): Promise<void> {
    if (!(await confirm.ask(tr('dev.hooks.rotate.confirm')))) return;
    const made = await action.run(() => api.developers.rotateSecret(store.id, endpoint.id));
    if (made !== undefined) setSecret(made.secret);
  }
  async function test(): Promise<void> {
    if ((await action.run(() => api.developers.sendTest(store.id, endpoint.id))) === undefined) return;
    notify(tr('dev.hooks.test.sent'));
    setLog(true);
    setSent((n) => n + 1);
  }
  async function remove(): Promise<void> {
    if (!(await confirm.ask(tr('dev.hooks.remove.confirm', { url: endpoint.url }), tr('dev.hooks.remove')))) return;
    const done = await action.run(async () => {
      await api.developers.removeEndpoint(store.id, endpoint.id);
      return true;
    });
    if (done === undefined) return;
    notify(tr('dev.hooks.removed'));
    reload();
  }

  return (
    <article className="card" aria-label={endpoint.url}>
      {confirm.dialog}
      <h3 dir="ltr">{endpoint.url}</h3>
      <p>
        <strong>{endpoint.enabled ? tr('dev.hooks.on') : tr('dev.hooks.off')}</strong>
        {endpoint.disabledReason === 'failures' ? <span className="notice warn"> {tr('dev.hooks.failing')}</span> : null}
      </p>
      {editing === undefined ? (
        <p lang="en" dir="ltr">{endpoint.topics.join(', ')}</p>
      ) : (
        <>
          <TopicBoxes value={editing} onChange={setEditing} prefix={endpoint.id} />
          <div className="actions">
            <button type="button" className="primary" disabled={action.busy} onClick={() => void save(editing)}>
              {tr('dev.hooks.save')}
            </button>
            <button type="button" className="bordered" onClick={() => setEditing(undefined)}>
              {tr('dev.hooks.cancel')}
            </button>
          </div>
        </>
      )}
      {secret === undefined ? null : <SecretNotice id={`secret-${endpoint.id}`} label={tr('dev.secret.signing')} value={secret} onClose={() => setSecret(undefined)} />}
      <ErrorNotice error={action.error} />
      <div className="actions">
        <button type="button" className="bordered" disabled={action.busy || !endpoint.enabled} onClick={() => void test()}>
          {tr('dev.hooks.test')}
        </button>
        <button type="button" className="bordered" onClick={() => setLog(!log)}>
          {log ? tr('dev.hooks.log.hide') : tr('dev.hooks.log')}
        </button>
        <button type="button" className="bordered" onClick={() => setEditing(endpoint.topics)}>
          {tr('dev.hooks.edit')}
        </button>
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void rotate()}>
          {tr('dev.hooks.rotate')}
        </button>
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void toggle()}>
          {endpoint.enabled ? tr('dev.hooks.disable') : tr('dev.hooks.enable')}
        </button>
        <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
          {tr('dev.hooks.remove')}
        </button>
      </div>
      {log ? <DeliveryLog endpoint={endpoint} version={sent} /> : null}
    </article>
  );
}

export function WebhooksSection(): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.developers.endpoints(store.id), `webhooks:${store.id}`);
  return (
    <section>
      <h2>{tr('dev.hooks.title')}</h2>
      <NewEndpoint reload={loader.reload} />
      <Loaded loader={loader}>
        {({ endpoints }) => (endpoints.length === 0 ? <p className="hint">{tr('dev.hooks.empty')}</p> : <>{endpoints.map((endpoint) => <EndpointCard key={endpoint.id} endpoint={endpoint} reload={loader.reload} />)}</>)}
      </Loaded>
      <div className="card">
        <h3>{tr('dev.verify.title')}</h3>
        <p lang={lang}>{tr('dev.verify.text')}</p>
        <pre className="code-sample" lang="en" dir="ltr" translate="no">
          <code>{EXAMPLE}</code>
        </pre>
      </div>
    </section>
  );
}

