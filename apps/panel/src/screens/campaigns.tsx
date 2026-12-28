// E-mail campaigns (spec 18.15): the list, a new one, and for the chosen one its numbers, preview, test, send,
// pause and resume.
import { useState, type ReactElement } from 'react';
import type { CampaignDetail } from '../api/engagement-api.ts';
import { formatMinor } from '../lib/money.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { CampaignEditor } from './campaign-editor.tsx';

export function CampaignsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const list = useLoad(() => api.campaigns.list(store.id), store.id);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [creating, setCreating] = useState(false);

  return (
    <>
      <PageHead title={tr('campaigns.title')}>
        <button
          type="button"
          className="primary"
          aria-pressed={creating}
          onClick={() => {
            setCreating(!creating);
            setChosen(undefined);
          }}
        >
          {tr('campaigns.new')}
        </button>
      </PageHead>
      <p className="hint">{tr('campaigns.hint')}</p>
      {creating ? (
        <section className="card" aria-label={tr('campaigns.new')}>
          <CampaignEditor
            initial={{ name: '', segmentId: null, content: {} }}
            submit={async (body) => {
              const made = await api.campaigns.create(store.id, body);
              setChosen(made.id);
            }}
            onSaved={() => {
              setCreating(false);
              list.reload();
            }}
          />
        </section>
      ) : null}
      <Loaded loader={list}>
        {({ items }) =>
          items.length === 0 ? (
            <Empty title={tr('campaigns.empty')} />
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('campaigns.title')}>
                <thead>
                  <tr>
                    <th scope="col">{tr('campaigns.col.name')}</th>
                    <th scope="col">{tr('campaigns.col.status')}</th>
                    <th scope="col" />
                  </tr>
                </thead>
                <tbody>
                  {items.map((campaign) => (
                    <tr key={campaign.id}>
                      <td dir="auto">{campaign.name}</td>
                      <td>{tr(`campaigns.status.${campaign.status}`)}</td>
                      <td>
                        <button
                          type="button"
                          className="bordered"
                          aria-pressed={chosen === campaign.id}
                          onClick={() => {
                            setChosen(chosen === campaign.id ? undefined : campaign.id);
                            setCreating(false);
                          }}
                        >
                          {tr('campaigns.open')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
      {chosen === undefined ? null : (
        <CampaignPanel
          key={chosen}
          id={chosen}
          onChanged={list.reload}
          onDeleted={() => {
            setChosen(undefined);
            list.reload();
          }}
        />
      )}
    </>
  );
}

function CampaignPanel({ id, onChanged, onDeleted }: { readonly id: string; readonly onChanged: () => void; readonly onDeleted: () => void }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const detail = useLoad(() => api.campaigns.get(store.id, id), `${store.id}|${id}`);
  return (
    <Loaded loader={detail}>
      {(loaded) => (
        <Details
          detail={loaded}
          onChanged={() => {
            detail.reload();
            onChanged();
          }}
          onDeleted={onDeleted}
        />
      )}
    </Loaded>
  );
}

function Details({ detail, onChanged, onDeleted }: { readonly detail: CampaignDetail; readonly onChanged: () => void; readonly onDeleted: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [at, setAt] = useState('');
  const [preview, setPreview] = useState<{ readonly language: 'ar' | 'en'; readonly subject: string; readonly text: string } | undefined>(undefined);
  const { campaign, results, audience } = detail;
  const draft = campaign.status === 'draft';
  const written = (['ar', 'en'] as const).filter((language) => campaign.content[language] !== undefined);
  const numbers = [
    ['recipients', String(results.recipients)],
    ['sent', String(results.sent)],
    ['failed', String(results.failed)],
    ['unsubscribed', String(results.unsubscribed)],
    ['clicks', String(results.clicks)],
    ['orders', String(results.orders)],
    ['revenue', formatMinor(results.revenueMinor, results.currency === '' ? store.currency : results.currency, lang)],
  ] as const;

  async function change(work: () => Promise<void>): Promise<void> {
    const done = await action.run(async () => {
      await work();
      return true;
    });
    if (done !== undefined) onChanged();
  }

  async function show(language: 'ar' | 'en'): Promise<void> {
    const found = await action.run(() => api.campaigns.preview(store.id, campaign.id, language));
    if (found !== undefined) setPreview({ language, ...found });
  }

  async function test(): Promise<void> {
    const language = written.includes(lang) ? lang : (written[0] ?? lang);
    const sent = await action.run(() => api.campaigns.test(store.id, campaign.id, language));
    if (sent !== undefined) notify(tr('campaigns.tested', { to: sent.to }));
  }

  async function send(): Promise<void> {
    if (await confirm.ask(tr('campaigns.send.confirm', { count: audience }), tr('campaigns.send'))) {
      await change(() => api.campaigns.send(store.id, campaign.id, at === '' ? undefined : new Date(at).toISOString()));
    }
  }

  async function remove(): Promise<void> {
    if (!(await confirm.ask(tr('campaigns.delete.confirm')))) return;
    const done = await action.run(async () => {
      await api.campaigns.remove(store.id, campaign.id);
      return true;
    });
    if (done !== undefined) onDeleted();
  }

  return (
    <section className="card" aria-label={campaign.name}>
      {confirm.dialog}
      <h2 dir="auto">{campaign.name}</h2>
      <p>
        <span className="pill">{tr(`campaigns.status.${campaign.status}`)}</span>
      </p>
      {draft ? (
        <p className="hint">{tr('campaigns.audience', { count: audience })}</p>
      ) : (
        <dl className="row">
          {numbers.map(([key, value]) => (
            <div key={key}>
              <dt>{tr(`campaigns.result.${key}`)}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <ErrorNotice error={action.error} />
      <div className="row">
        {written.map((language) => (
          <button key={language} type="button" className="bordered" disabled={action.busy} onClick={() => void show(language)}>
            {tr(`campaigns.preview.${language}`)}
          </button>
        ))}
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void test()}>
          {tr('campaigns.test')}
        </button>
        {campaign.status === 'sending' || campaign.status === 'scheduled' ? (
          <button type="button" className="bordered" disabled={action.busy} onClick={() => void change(() => api.campaigns.pause(store.id, campaign.id))}>
            {tr('campaigns.pause')}
          </button>
        ) : null}
        {campaign.status === 'paused' ? (
          <button type="button" className="primary" disabled={action.busy} onClick={() => void change(() => api.campaigns.resume(store.id, campaign.id))}>
            {tr('campaigns.resume')}
          </button>
        ) : null}
      </div>
      {preview === undefined ? null : (
        <div className="card" dir={preview.language === 'ar' ? 'rtl' : 'ltr'} lang={preview.language}>
          <h3>{preview.subject}</h3>
          <p style={{ whiteSpace: 'pre-line' }}>{preview.text}</p>
        </div>
      )}
      {draft ? (
        <>
          <TextField label={tr('campaigns.at')} type="datetime-local" value={at} onChange={setAt} />
          <div className="row">
            <button type="button" className="primary" disabled={action.busy} onClick={() => void send()}>
              {tr('campaigns.send')}
            </button>
            <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
              {tr('campaigns.delete')}
            </button>
          </div>
          <CampaignEditor initial={{ name: campaign.name, segmentId: campaign.segmentId, content: campaign.content }} submit={(body) => api.campaigns.update(store.id, campaign.id, body)} onSaved={onChanged} />
        </>
      ) : null}
    </section>
  );
}
