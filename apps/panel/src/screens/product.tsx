// One product (spec 13.4): its text, options, variants and stock, and the button that publishes it. A new
// product is only the text; the rest appears once it exists.
import { useState, type ReactElement } from 'react';
import type { Product } from '../api/schemas.ts';
import { pick } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { useConfirm } from '../ui/confirm.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice, Loaded, PageHead, StatusPill } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';
import { OptionsEditor } from './options-editor.tsx';
import { ProductAddons } from './product-addons.tsx';
import { ProductDetails } from './product-details.tsx';
import { ProductFields } from './product-fields.tsx';
import { ProductSales } from './product-sales.tsx';
import { ProductTaxClass } from './product-tax.tsx';
import { ProductImages } from './product-images.tsx';
import { StockPanel } from './stock.tsx';
import { VariantExtras } from './variant-extras.tsx';
import { VariantsPanel } from './variants.tsx';

export function ProductScreen({ productId }: { readonly productId: string | undefined }): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  const back = (
    <a className="btn" href={hashOf({ screen: 'products', storeId: store.id })}>
      {tr('product.back')}
    </a>
  );
  if (productId === undefined) {
    return (
      <>
        <PageHead title={tr('product.new.title')}>{back}</PageHead>
        <ProductDetails product={undefined} onSaved={() => undefined} />
      </>
    );
  }
  return <Existing productId={productId} back={back} />;
}

function Existing({ productId, back }: { readonly productId: string; readonly back: ReactElement }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const loader = useLoad<Product>(() => api.products.get(store.id, productId), `${store.id}|${productId}`);
  return <Loaded loader={loader}>{(product) => <Body product={product} back={back} onChange={loader.set} />}</Loaded>;
}

function Body({ product, back, onChange }: { readonly product: Product; readonly back: ReactElement; readonly onChange: (product: Product) => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [version, setVersion] = useState(0);
  const action = useAction();
  const confirm = useConfirm();
  const title = pick(lang, product.titleAr, product.titleEn);
  const toList = (): void => { globalThis.location.hash = hashOf({ screen: 'products', storeId: store.id }); };

  async function move(kind: 'publish' | 'archive'): Promise<void> {
    const moved = await action.run(() => (kind === 'publish' ? api.products.publish(store.id, product.id) : api.products.archive(store.id, product.id)));
    if (moved === undefined) return;
    notify(tr(kind === 'publish' ? 'product.published' : 'product.archived'));
    onChange(moved);
  }

  async function copy(): Promise<void> {
    const made = await action.run(() => api.products.duplicate(store.id, product.id));
    if (made === undefined) return;
    notify(tr('product.copied'));
    globalThis.location.hash = hashOf({ screen: 'product', storeId: store.id, productId: made.id });
  }

  async function remove(): Promise<void> {
    if (!(await confirm.ask(tr('product.delete.confirm'), tr('product.delete')))) return;
    const done = await action.run(() => api.products.remove(store.id, product.id));
    if (done === undefined) return;
    if (done.outcome === 'deleted') {
      notify(tr('product.deleted'));
      toList();
      return;
    }
    // An order names it: it was archived instead, and stays here to be read.
    notify(tr('product.delete.archived'));
    onChange(await api.products.get(store.id, product.id));
  }

  return (
    <>
      {confirm.dialog}
      <PageHead title={title}>
        <StatusPill status={product.status} />
        {product.status === 'active' ? null : (
          <button type="button" className="primary" disabled={action.busy} onClick={() => void move('publish')}>
            {tr('product.publish')}
          </button>
        )}
        {product.status === 'archived' ? null : (
          <button type="button" className="bordered" disabled={action.busy} onClick={() => void move('archive')}>
            {tr('product.archive')}
          </button>
        )}
        <button type="button" className="bordered" disabled={action.busy} onClick={() => void copy()}>
          {tr('product.copy')}
        </button>
        <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void remove()}>
          {tr('product.delete')}
        </button>
        {back}
      </PageHead>
      <ErrorNotice error={action.error} />
      <ProductDetails key={`details-${String(product.version)}-${String(version)}`} product={product} onSaved={(saved) => { setVersion((n) => n + 1); onChange(saved); }} />
      <ProductSales key={`sales-${String(product.version)}`} product={product} onSaved={onChange} />
      <ProductTaxClass key={`tax-${product.id}`} productId={product.id} />
      <ProductImages key={`images-${product.id}`} product={product} />
      <ProductAddons key={`addons-${product.id}`} product={product} />
      <ProductFields key={`fields-${product.id}`} product={product} />
      <OptionsEditor key={`options-${String(product.version)}`} product={product} onSaved={onChange} />
      <VariantsPanel key={`variants-${String(product.variants.length)}-${String(product.version)}`} product={product} onSaved={onChange} />
      <VariantExtras key={`extras-${String(product.version)}`} product={product} onSaved={onChange} />
      <StockPanel product={product} />
    </>
  );
}
