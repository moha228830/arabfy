// The form of one campaign (spec 18.15): name, audience, and a subject with simple blocks in Arabic, English or both.
import { useState, type ReactElement } from 'react';
import type { Block, CampaignBody, Content } from '../api/engagement-api.ts';
import { pick } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { CheckField, SelectField, TextField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

const KINDS = ['heading', 'text', 'image', 'button', 'products'] as const;
const LANGUAGES = ['ar', 'en'] as const;
type Language = (typeof LANGUAGES)[number];

interface Draft {
  readonly on: boolean;
  readonly subject: string;
  /** Each block with a key of its own: removing one must not move another's text. */
  readonly blocks: readonly { readonly key: number; readonly block: Block }[];
}

let nextKey = 0;
const keyed = (block: Block): { readonly key: number; readonly block: Block } => {
  nextKey += 1;
  return { key: nextKey, block };
};

const empty = (kind: (typeof KINDS)[number]): Block => {
  if (kind === 'image') return { type: 'image', mediaId: '', alt: '' };
  if (kind === 'button') return { type: 'button', label: '', path: '/' };
  if (kind === 'products') return { type: 'products', productIds: [] };
  return { type: kind, text: '' };
};

function draftOf(content: Content, language: Language, first: boolean): Draft {
  const version = content[language];
  if (version === undefined) return { on: first, subject: '', blocks: [] };
  return { on: true, subject: version.subject, blocks: version.blocks.map(keyed) };
}

export function CampaignEditor({ initial, submit, onSaved }: { readonly initial: CampaignBody; readonly submit: (body: CampaignBody) => Promise<unknown>; readonly onSaved: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [name, setName] = useState(initial.name);
  const [segmentId, setSegmentId] = useState(initial.segmentId ?? '');
  const [ar, setAr] = useState(() => draftOf(initial.content, 'ar', Object.keys(initial.content).length === 0 && lang === 'ar'));
  const [en, setEn] = useState(() => draftOf(initial.content, 'en', Object.keys(initial.content).length === 0 && lang === 'en'));
  const segments = useLoad(() => api.segments.list(store.id), store.id);

  async function save(): Promise<void> {
    const content: Content = {
      ...(ar.on ? { ar: { subject: ar.subject, blocks: ar.blocks.map((entry) => entry.block) } } : {}),
      ...(en.on ? { en: { subject: en.subject, blocks: en.blocks.map((entry) => entry.block) } } : {}),
    };
    const done = await action.run(async () => {
      await submit({ name, segmentId: segmentId === '' ? null : segmentId, content });
      return true;
    });
    if (done === undefined) return;
    notify(tr('campaigns.saved'));
    onSaved();
  }

  return (
    <>
      <TextField label={tr('campaigns.name')} value={name} onChange={setName} maxLength={120} required />
      <Loaded loader={segments}>
        {(list) => (
          <SelectField label={tr('campaigns.segment')} value={segmentId} onChange={setSegmentId}>
            <option value="">{tr('campaigns.segment.all')}</option>
            {list.map((segment) => (
              <option key={segment.id} value={segment.id}>
                {segment.name}
              </option>
            ))}
          </SelectField>
        )}
      </Loaded>
      <LanguageFields language="ar" draft={ar} onChange={setAr} />
      <LanguageFields language="en" draft={en} onChange={setEn} />
      <ErrorNotice error={action.error} />
      <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
        {tr('campaigns.save')}
      </button>
    </>
  );
}

function LanguageFields({ language, draft, onChange }: { readonly language: Language; readonly draft: Draft; readonly onChange: (next: Draft) => void }): ReactElement {
  const { tr } = usePanel();
  const [kind, setKind] = useState<(typeof KINDS)[number]>('text');
  const replace = (key: number, block: Block): void => onChange({ ...draft, blocks: draft.blocks.map((entry) => (entry.key === key ? { key, block } : entry)) });
  return (
    <fieldset>
      <legend>{tr(`campaigns.language.${language}`)}</legend>
      <CheckField label={tr('campaigns.language.use')} checked={draft.on} onChange={(on) => onChange({ ...draft, on })} />
      {draft.on ? (
        <>
          <TextField label={tr('campaigns.subject')} value={draft.subject} onChange={(subject) => onChange({ ...draft, subject })} maxLength={150} dir={language === 'ar' ? 'rtl' : 'ltr'} />
          {draft.blocks.map(({ key, block }) => (
            <div className="card" key={key}>
              <h3>{tr(`campaigns.block.${block.type}`)}</h3>
              <BlockFields block={block} language={language} onChange={(next) => replace(key, next)} />
              <button type="button" className="bordered danger" onClick={() => onChange({ ...draft, blocks: draft.blocks.filter((entry) => entry.key !== key) })}>
                {tr('campaigns.block.remove')}
              </button>
            </div>
          ))}
          <div className="row">
            <SelectField label={tr('campaigns.block.add')} value={kind} onChange={(value) => setKind(KINDS.find((k) => k === value) ?? 'text')}>
              {KINDS.map((value) => (
                <option key={value} value={value}>
                  {tr(`campaigns.block.${value}`)}
                </option>
              ))}
            </SelectField>
            <button type="button" className="bordered" onClick={() => onChange({ ...draft, blocks: [...draft.blocks, keyed(empty(kind))] })}>
              {tr('campaigns.block.add')}
            </button>
          </div>
        </>
      ) : null}
    </fieldset>
  );
}

function BlockFields({ block, language, onChange }: { readonly block: Block; readonly language: Language; readonly onChange: (next: Block) => void }): ReactElement {
  const { tr } = usePanel();
  const dir = language === 'ar' ? 'rtl' : 'ltr';
  if (block.type === 'heading' || block.type === 'text') {
    return <TextField label={tr(`campaigns.block.${block.type}`)} value={block.text} onChange={(text) => onChange({ type: block.type, text })} multiline={block.type === 'text'} maxLength={block.type === 'heading' ? 150 : 3000} dir={dir} />;
  }
  if (block.type === 'button') {
    return (
      <>
        <TextField label={tr('campaigns.block.label')} value={block.label} onChange={(label) => onChange({ ...block, label })} maxLength={60} dir={dir} />
        <TextField label={tr('campaigns.block.path')} value={block.path} onChange={(path) => onChange({ ...block, path })} maxLength={200} dir="ltr" />
      </>
    );
  }
  if (block.type === 'image') return <ImageFields block={block} onChange={onChange} />;
  return <ProductFields block={block} onChange={onChange} />;
}

function ImageFields({ block, onChange }: { readonly block: Extract<Block, { type: 'image' }>; readonly onChange: (next: Block) => void }): ReactElement {
  const { api, tr } = usePanel();
  const store = useStore();
  const media = useLoad(() => api.media.list(store.id, { limit: 50 }), store.id);
  return (
    <>
      <Loaded loader={media}>
        {(page) => (
          <SelectField label={tr('campaigns.block.picture')} value={block.mediaId} onChange={(mediaId) => onChange({ ...block, mediaId })}>
            <option value="">—</option>
            {page.items.map((item, index) => (
              <option key={item.id} value={item.id}>
                {`${String(index + 1)} · ${item.width === null ? item.contentType : `${String(item.width)}×${String(item.height)}`}`}
              </option>
            ))}
          </SelectField>
        )}
      </Loaded>
      <TextField label={tr('campaigns.block.alt')} value={block.alt} onChange={(alt) => onChange({ ...block, alt })} maxLength={200} />
    </>
  );
}

function ProductFields({ block, onChange }: { readonly block: Extract<Block, { type: 'products' }>; readonly onChange: (next: Block) => void }): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const products = useLoad(() => api.products.list(store.id, { status: 'active', limit: 100 }), store.id);
  return (
    <fieldset>
      <legend>{tr('campaigns.block.pick')}</legend>
      <Loaded loader={products}>
        {(page) => (
          <>
            {page.items.map((product) => {
              const chosen = block.productIds.includes(product.id);
              return (
                <CheckField
                  key={product.id}
                  label={pick(lang, product.titleAr, product.titleEn)}
                  checked={chosen}
                  disabled={!chosen && block.productIds.length >= 8}
                  onChange={(on) => onChange({ type: 'products', productIds: on ? [...block.productIds, product.id] : block.productIds.filter((id) => id !== product.id) })}
                />
              );
            })}
          </>
        )}
      </Loaded>
    </fieldset>
  );
}
