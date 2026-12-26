// What a product says about how it is sold (spec 18.5): brand and tags, a schedule that shows and hides it by itself,
// pre-order, selling by weight or a unit, and the least, the step and the most of one line. One save sends only what changed.
import { useState, type ReactElement } from 'react';
import type { ProductText } from '../api/api.ts';
import type { Product } from '../api/schemas.ts';
import { isoOf, localInput, tagsOf, wholeOf } from '../lib/catalog-forms.ts';
import { CheckField, TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

interface Draft {
  readonly brand: string;
  readonly tags: string;
  readonly publishAt: string;
  readonly unpublishAt: string;
  readonly preorder: boolean;
  readonly preorderOn: string;
  readonly byWeight: boolean;
  readonly unitAr: string;
  readonly unitEn: string;
  readonly step: string;
  readonly min: string;
  readonly max: string;
}

const draftOf = (p: Product): Draft => ({
  brand: p.brand,
  tags: p.tags.join(', '),
  publishAt: localInput(p.publishAt),
  unpublishAt: localInput(p.unpublishAt),
  preorder: p.preorder,
  preorderOn: p.preorderExpectedOn ?? '',
  byWeight: p.soldByWeight,
  unitAr: p.unitAr,
  unitEn: p.unitEn,
  step: String(p.quantityStep),
  min: String(p.minQuantity),
  max: p.maxQuantity === null ? '' : String(p.maxQuantity),
});

export function ProductSales({ product, onSaved }: { readonly product: Product; readonly onSaved: (product: Product) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [draft, setDraft] = useState<Draft>(() => draftOf(product));
  const [problem, setProblem] = useState<'time' | 'number' | undefined>(undefined);
  const action = useAction();
  const set = <K extends keyof Draft>(name: K) => (value: Draft[K]): void => {
    setProblem(undefined);
    setDraft((was) => ({ ...was, [name]: value }));
  };

  async function save(): Promise<void> {
    const publishAt = isoOf(draft.publishAt);
    const unpublishAt = isoOf(draft.unpublishAt);
    if (publishAt === undefined || unpublishAt === undefined) { setProblem('time'); return; }
    const step = wholeOf(draft.step);
    const min = wholeOf(draft.min);
    const max = draft.max.trim() === '' ? null : wholeOf(draft.max);
    if (step === undefined || min === undefined || max === undefined) { setProblem('number'); return; }
    const body: ProductText = {
      brand: draft.brand.trim(),
      tags: tagsOf(draft.tags),
      publishAt,
      unpublishAt,
      preorder: draft.preorder,
      preorderExpectedOn: draft.preorder && draft.preorderOn !== '' ? draft.preorderOn : null,
      soldByWeight: draft.byWeight,
      unitAr: draft.byWeight ? draft.unitAr.trim() : '',
      unitEn: draft.byWeight ? draft.unitEn.trim() : '',
      quantityStep: step,
      minQuantity: min,
      maxQuantity: max,
    };
    const saved = await action.run(() => api.products.update(store.id, product.id, body));
    if (saved === undefined) return;
    notify(tr('sales.saved'));
    onSaved(saved);
  }

  return (
    <form
      className="card"
      aria-labelledby="sales-title"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <h2 id="sales-title">{tr('sales.title')}</h2>
      <p className="hint">{tr('sales.hint')}</p>
      <div className="field-pair">
        <TextField label={tr('sales.brand')} value={draft.brand} onChange={set('brand')} />
        <TextField label={tr('sales.tags')} value={draft.tags} onChange={set('tags')} />
      </div>
      <div className="field-pair">
        <TextField label={tr('sales.publishAt')} value={draft.publishAt} onChange={set('publishAt')} type="datetime-local" dir="ltr" hint={tr('sales.schedule.hint')} />
        <TextField label={tr('sales.unpublishAt')} value={draft.unpublishAt} onChange={set('unpublishAt')} type="datetime-local" dir="ltr" />
      </div>
      <CheckField label={tr('sales.preorder')} checked={draft.preorder} onChange={set('preorder')} />
      {draft.preorder ? <TextField label={tr('sales.preorderOn')} value={draft.preorderOn} onChange={set('preorderOn')} type="date" dir="ltr" /> : null}
      <CheckField label={tr('sales.byWeight')} checked={draft.byWeight} onChange={set('byWeight')} />
      {draft.byWeight ? (
        <div className="field-pair">
          <TextField label={tr('sales.unit.ar')} value={draft.unitAr} onChange={set('unitAr')} lang="ar" dir="rtl" />
          <TextField label={tr('sales.unit.en')} value={draft.unitEn} onChange={set('unitEn')} lang="en" dir="ltr" />
        </div>
      ) : null}
      <div className="field-pair">
        <TextField label={tr('sales.step')} value={draft.step} onChange={set('step')} dir="ltr" inputMode="numeric" />
        <TextField label={tr('sales.min')} value={draft.min} onChange={set('min')} dir="ltr" inputMode="numeric" />
        <TextField label={tr('sales.max')} value={draft.max} onChange={set('max')} dir="ltr" inputMode="numeric" />
      </div>
      {problem === undefined ? null : (
        <p className="notice error" role="alert">
          {tr(problem === 'time' ? 'sales.invalid.time' : 'sales.invalid.number')}
        </p>
      )}
      <ErrorNotice error={action.error} />
      <div className="row end">
        <button type="submit" className="primary" disabled={action.busy}>
          {action.busy ? tr('state.saving') : tr('sales.save')}
        </button>
      </div>
    </form>
  );
}
