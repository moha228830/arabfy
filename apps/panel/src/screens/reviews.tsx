// Reviews (spec 18.15): how they are published, and each one with what a merchant may do: approve, hide, delete,
// and reply once. Everything the buyer wrote is drawn as text.
import { useState, type ReactElement } from 'react';
import type { Review, ReviewSettings } from '../api/engagement-api.ts';
import { dayText } from './customers.tsx';
import { pick } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { useConfirm } from '../ui/confirm.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { Empty, ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const FILTERS = ['pending', 'approved', 'hidden'] as const;

export function ReviewsScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const settings = useLoad(() => api.reviews.settings(store.id), store.id);
  const list = useLoad(() => api.reviews.list(store.id, { page, ...(status === '' ? {} : { status }) }), `${store.id}|${status}|${String(page)}`);

  return (
    <>
      <PageHead title={tr('reviews.title')} />
      <Loaded loader={settings}>{(loaded) => <Settings initial={loaded} />}</Loaded>
      <div className="card">
        <SelectField
          label={tr('reviews.filter')}
          value={status}
          onChange={(value) => {
            setStatus(value);
            setPage(1);
          }}
        >
          <option value="">{tr('reviews.filter.all')}</option>
          {FILTERS.map((value) => (
            <option key={value} value={value}>
              {tr(`reviews.status.${value}`)}
            </option>
          ))}
        </SelectField>
      </div>
      <Loaded loader={list}>
        {(found) => (
          <>
            {found.items.length === 0 ? <Empty title={tr('reviews.empty')} /> : found.items.map((review) => <ReviewCard key={review.id} review={review} onChanged={list.reload} />)}
            <div className="row">
              {page > 1 ? (
                <button type="button" className="bordered" onClick={() => setPage(page - 1)}>
                  {tr('reviews.previous')}
                </button>
              ) : null}
              {page * found.pageSize < found.total ? (
                <button type="button" className="bordered" onClick={() => setPage(page + 1)}>
                  {tr('reviews.next')}
                </button>
              ) : null}
            </div>
          </>
        )}
      </Loaded>
    </>
  );
}

function Settings({ initial }: { readonly initial: ReviewSettings }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [mode, setMode] = useState(initial.publishMode);
  const [invites, setInvites] = useState(initial.invites);
  const [words, setWords] = useState(initial.blockedWords.join('\n'));

  async function save(): Promise<void> {
    const blockedWords = words.split('\n').map((word) => word.trim()).filter((word) => word !== '');
    const saved = await action.run(() => api.reviews.saveSettings(store.id, { publishMode: mode, invites, blockedWords }));
    if (saved !== undefined) notify(tr('reviews.saved'));
  }

  return (
    <section className="card" aria-labelledby="review-settings">
      <h2 id="review-settings">{tr('reviews.settings')}</h2>
      <SelectField label={tr('reviews.publishMode')} value={mode} onChange={(value) => setMode(value === 'auto' ? 'auto' : 'hold')}>
        <option value="hold">{tr('reviews.publishMode.hold')}</option>
        <option value="auto">{tr('reviews.publishMode.auto')}</option>
      </SelectField>
      <CheckField label={tr('reviews.invites')} checked={invites} onChange={setInvites} />
      <TextField label={tr('reviews.words')} hint={tr('reviews.words.hint')} value={words} onChange={setWords} multiline />
      <ErrorNotice error={action.error} />
      <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
        {tr('reviews.save')}
      </button>
    </section>
  );
}

function ReviewCard({ review, onChanged }: { readonly review: Review; readonly onChanged: () => void }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const action = useAction();
  const confirm = useConfirm();
  const [reply, setReply] = useState('');

  async function change(work: () => Promise<void>): Promise<void> {
    const done = await action.run(async () => {
      await work();
      return true;
    });
    if (done !== undefined) onChanged();
  }

  async function remove(): Promise<void> {
    if (await confirm.ask(tr('reviews.delete.confirm'))) await change(() => api.reviews.remove(store.id, review.id));
  }

  return (
    <article className="card" aria-label={pick(lang, review.productTitleAr, review.productTitleEn)}>
      {confirm.dialog}
      <h2>{pick(lang, review.productTitleAr, review.productTitleEn)}</h2>
      <p>
        <span aria-label={tr('reviews.stars', { rating: review.rating })} role="img">
          {'★'.repeat(review.rating) + '☆'.repeat(5 - review.rating)}
        </span>{' '}
        <span className={review.status === 'approved' ? 'pill live' : review.status === 'pending' ? 'pill warn' : 'pill'}>{tr(`reviews.status.${review.status}`)}</span>
      </p>
      <p className="hint">
        <bdi>{review.author === '' ? tr('reviews.anonymous') : review.author}</bdi> · {tr('reviews.order', { number: review.orderNumber })} · {dayText(lang, review.createdAt)}
      </p>
      {review.title === '' ? null : (
        <p>
          <strong dir="auto">{review.title}</strong>
        </p>
      )}
      {review.body === '' ? null : <p dir="auto">{review.body}</p>}
      {review.photos.length === 0 ? null : (
        <div className="row">
          {review.photos.map((src) => (
            <img key={src} src={src} alt={tr('reviews.photo')} width={96} />
          ))}
        </div>
      )}
      {review.reply === null ? (
        <>
          <TextField label={tr('reviews.reply')} value={reply} onChange={setReply} multiline maxLength={1000} />
          <button type="button" className="bordered" disabled={action.busy || reply.trim() === ''} onClick={() => void change(() => api.reviews.reply(store.id, review.id, reply.trim()))}>
            {tr('reviews.reply.send')}
          </button>
        </>
      ) : (
        <p dir="auto">
          <strong>{tr('reviews.replied')}: </strong>
          {review.reply}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <div className="row">
        {review.status === 'approved' ? null : (
          <button type="button" className="primary" disabled={action.busy} onClick={() => void change(() => api.reviews.approve(store.id, review.id))}>
            {tr('reviews.approve')}
          </button>
        )}
        {review.status === 'hidden' ? null : (
          <button type="button" className="bordered" disabled={action.busy} onClick={() => void change(() => api.reviews.hide(store.id, review.id))}>
            {tr('reviews.hide')}
          </button>
        )}
        <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
          {tr('reviews.delete')}
        </button>
      </div>
    </article>
  );
}
