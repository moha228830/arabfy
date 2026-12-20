// The text of a product: titles, descriptions, its link and its search listing (spec 9.1). Creating needs a
// title in one language at least; the form says so before it asks the server.
import { useState, type FormEvent, type ReactElement } from 'react';
import type { NewProduct, ProductText } from '../api/api.ts';
import type { Product } from '../api/schemas.ts';
import { go } from '../lib/use-route.ts';
import { ApiError } from '../api/http.ts';
import { TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

interface Draft {
  readonly titleAr: string;
  readonly titleEn: string;
  readonly descriptionAr: string;
  readonly descriptionEn: string;
  readonly handle: string;
  readonly seoTitleAr: string;
  readonly seoTitleEn: string;
  readonly seoDescriptionAr: string;
  readonly seoDescriptionEn: string;
}

const draftOf = (product: Product | undefined): Draft => ({
  titleAr: product?.titleAr ?? '',
  titleEn: product?.titleEn ?? '',
  descriptionAr: product?.descriptionAr ?? '',
  descriptionEn: product?.descriptionEn ?? '',
  handle: product?.handle ?? '',
  seoTitleAr: product?.seoTitleAr ?? '',
  seoTitleEn: product?.seoTitleEn ?? '',
  seoDescriptionAr: product?.seoDescriptionAr ?? '',
  seoDescriptionEn: product?.seoDescriptionEn ?? '',
});

export function ProductDetails({ product, onSaved }: { readonly product: Product | undefined; readonly onSaved: (product: Product) => void }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [draft, setDraft] = useState<Draft>(() => draftOf(product));
  const [titleMissing, setTitleMissing] = useState(false);
  const action = useAction();
  const set = (name: keyof Draft) => (value: string): void => {
    setDraft((was) => ({ ...was, [name]: value }));
    if (name === 'titleAr' || name === 'titleEn') setTitleMissing(false);
  };

  async function save(): Promise<void> {
    if (draft.titleAr.trim() === '' && draft.titleEn.trim() === '') {
      setTitleMissing(true);
      return;
    }
    const saved = await action.run(async () => {
      if (product === undefined) {
        const body: NewProduct = {
          ...(draft.titleAr.trim() === '' ? {} : { titleAr: draft.titleAr.trim() }),
          ...(draft.titleEn.trim() === '' ? {} : { titleEn: draft.titleEn.trim() }),
          ...(draft.descriptionAr === '' ? {} : { descriptionAr: draft.descriptionAr }),
          ...(draft.descriptionEn === '' ? {} : { descriptionEn: draft.descriptionEn }),
          ...(draft.handle.trim() === '' ? {} : { handle: draft.handle.trim() }),
        };
        return api.products.create(store.id, body);
      }
      const text: ProductText = {
        titleAr: draft.titleAr.trim(),
        titleEn: draft.titleEn.trim(),
        descriptionAr: draft.descriptionAr,
        descriptionEn: draft.descriptionEn,
        seoTitleAr: draft.seoTitleAr,
        seoTitleEn: draft.seoTitleEn,
        seoDescriptionAr: draft.seoDescriptionAr,
        seoDescriptionEn: draft.seoDescriptionEn,
      };
      const updated = await api.products.update(store.id, product.id, text);
      return draft.handle.trim() !== '' && draft.handle.trim() !== product.handle ? api.products.changeHandle(store.id, product.id, draft.handle.trim()) : updated;
    });
    if (saved === undefined) return;
    notify(tr(product === undefined ? 'product.created' : 'product.saved'));
    if (product === undefined) go({ screen: 'product', storeId: store.id, productId: saved.id });
    else onSaved(saved);
  }

  const handleRefused = action.error instanceof ApiError && action.error.code.startsWith('catalog.handle');
  return (
    <form
      className="card"
      aria-label={tr('product.form')}
      noValidate
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="field-pair">
        <TextField label={tr('product.title.ar')} value={draft.titleAr} onChange={set('titleAr')} lang="ar" dir="rtl" error={titleMissing ? tr('product.titleRequired') : undefined} />
        <TextField label={tr('product.title.en')} value={draft.titleEn} onChange={set('titleEn')} lang="en" dir="ltr" invalid={titleMissing} />
      </div>
      <div className="field-pair">
        <TextField label={tr('product.description.ar')} value={draft.descriptionAr} onChange={set('descriptionAr')} lang="ar" dir="rtl" multiline />
        <TextField label={tr('product.description.en')} value={draft.descriptionEn} onChange={set('descriptionEn')} lang="en" dir="ltr" multiline />
      </div>
      <TextField label={tr('product.handle')} value={draft.handle} onChange={set('handle')} dir="ltr" hint={tr('product.handle.hint')} invalid={handleRefused} />
      {product === undefined ? null : (
        <details>
          <summary>{tr('product.seo')}</summary>
          <div className="field-pair">
            <TextField label={tr('product.seo.title.ar')} value={draft.seoTitleAr} onChange={set('seoTitleAr')} lang="ar" dir="rtl" />
            <TextField label={tr('product.seo.title.en')} value={draft.seoTitleEn} onChange={set('seoTitleEn')} lang="en" dir="ltr" />
            <TextField label={tr('product.seo.description.ar')} value={draft.seoDescriptionAr} onChange={set('seoDescriptionAr')} lang="ar" dir="rtl" multiline />
            <TextField label={tr('product.seo.description.en')} value={draft.seoDescriptionEn} onChange={set('seoDescriptionEn')} lang="en" dir="ltr" multiline />
          </div>
        </details>
      )}
      <ErrorNotice error={action.error} />
      <div className="row end">
        <button type="submit" className="primary" disabled={action.busy}>
          {action.busy ? tr('state.saving') : tr(product === undefined ? 'product.create' : 'product.save')}
        </button>
      </div>
    </form>
  );
}
