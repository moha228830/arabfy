// The store policies (spec 14): the return, privacy and contact texts a shopper reads on the storefront,
// each in Arabic and English, with a link to the live page. Until the merchant saves a text, the one shown is
// the platform's template made from the store's details, and the card says so.
import { useState, type FormEvent, type ReactElement } from 'react';
import { POLICY_KINDS, type PolicyKind, type PolicyView } from '../api/account-schemas.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded, PageHead } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const MAX = 20_000;

/** A blank left to fill in («[عدد]», «[number]»): the same rule the server refuses a text by. */
const BLANK = /\[[^\]\n\p{N}]*\p{L}[^\]\n\p{N}]*\]/gu;

function blanksIn(...texts: readonly string[]): string[] {
  return [...new Set(texts.flatMap((text) => text.match(BLANK) ?? []))];
}

function templateHint(kind: PolicyKind): 'policies.templateReturn' | 'policies.templateContact' | undefined {
  if (kind === 'return') return 'policies.templateReturn';
  return kind === 'contact' ? 'policies.templateContact' : undefined;
}

function PolicyCard({ policy, liveUrl, onSaved }: { readonly policy: PolicyView; readonly liveUrl: string | undefined; readonly onSaved: (policy: PolicyView) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [bodyAr, setBodyAr] = useState(policy.bodyAr);
  const [bodyEn, setBodyEn] = useState(policy.bodyEn);
  const action = useAction();
  const title = tr(`policies.kind.${policy.kind}`);
  const blanks = blanksIn(bodyAr, bodyEn);
  const detail = policy.customised ? undefined : templateHint(policy.kind);

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    const saved = await action.run(() => api.policies.save(store.id, policy.kind, { bodyAr, bodyEn }));
    if (saved === undefined) return;
    setBodyAr(saved.bodyAr);
    setBodyEn(saved.bodyEn);
    onSaved(saved);
    notify(tr('policies.saved'));
  }

  return (
    <form className="card" aria-label={title} data-policy={policy.kind} onSubmit={(event) => void submit(event)} noValidate>
      <h2>{title}</h2>
      <p className="hint">{policy.customised ? tr('policies.custom') : detail === undefined ? tr('policies.template') : tr(detail)}</p>
      {blanks.length === 0 ? null : (
        <p className="notice warn" role="alert" data-blanks>
          <span>
            {tr('policies.placeholder')} <bdi dir="auto">{blanks.join('  ')}</bdi>
          </span>
        </p>
      )}
      <TextField label={tr('policies.ar')} value={bodyAr} onChange={setBodyAr} dir="rtl" lang="ar" multiline maxLength={MAX} />
      <TextField label={tr('policies.en')} value={bodyEn} onChange={setBodyEn} dir="ltr" lang="en" multiline maxLength={MAX} />
      <ErrorNotice error={action.error} />
      <div className="actions">
        <button type="submit" className="primary" disabled={action.busy || blanks.length > 0}>
          {action.busy ? tr('state.saving') : tr('policies.save')}
        </button>
        {liveUrl === undefined ? (
          <span className="hint">{tr('policies.notLive')}</span>
        ) : (
          <a className="btn bordered" href={`${liveUrl}/policies/${policy.kind}`} target="_blank" rel="noopener">
            {tr('policies.view')}
          </a>
        )}
      </div>
    </form>
  );
}

export function PoliciesScreen(): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const loader = useLoad(() => api.policies.list(store.id), `policies:${store.id}`);
  const live = useLoad(() => api.policies.liveUrl(store.id).catch(() => undefined), `policies-live:${store.id}`);
  const liveUrl = live.load.state === 'ready' ? live.load.data : undefined;
  return (
    <>
      <PageHead title={tr('policies.title')} />
      <p className="hint">{tr('policies.hint')}</p>
      <Loaded loader={loader}>
        {(policies) =>
          POLICY_KINDS.flatMap((kind: PolicyKind) => {
            const policy = policies.find((p) => p.kind === kind);
            return policy === undefined ? [] : [<PolicyCard key={kind} policy={policy} liveUrl={liveUrl} onSaved={(saved) => loader.set(policies.map((p) => (p.kind === saved.kind ? saved : p)))} />];
          })
        }
      </Loaded>
    </>
  );
}
