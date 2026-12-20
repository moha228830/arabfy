// A product's pictures (spec 9.1, 13.4): the ones attached, in the order the store shows them, each with
// what it shows in Arabic and in English; the way to put them in order, to take one off, and to add one,
// from the media library or by uploading a new file. A change is saved as it is made, one at a time, and the
// server answers with the product, whose pictures are what is drawn.
import { useState, type ReactElement } from 'react';
import type { Product, ProductImage } from '../api/schemas.ts';
import { TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction, type Action } from '../ui/use-action.ts';
import { PictureLibrary } from './picture-library.tsx';

/** What the server holds at most for one product (src/modules/catalog MAX_IMAGES). */
export const MOST_PICTURES = 20;

export function ProductImages({ product }: { readonly product: Product }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const [images, setImages] = useState<readonly ProductImage[]>(product.images);
  const action = useAction();

  /** Runs one change and draws the pictures the server answers with. */
  async function change(work: () => Promise<Product>, saidKey?: 'product.images.saved' | 'product.images.removed' | 'product.images.added'): Promise<boolean> {
    const done = await action.run(work);
    if (done === undefined) return false;
    setImages(done.images);
    if (saidKey !== undefined) notify(tr(saidKey));
    return true;
  }

  const move = (index: number, by: number): Promise<boolean> => {
    const order = images.map((image) => image.id);
    const [taken] = order.splice(index, 1);
    if (taken === undefined) return Promise.resolve(false);
    order.splice(index + by, 0, taken);
    return change(() => api.products.reorderImages(store.id, product.id, order));
  };

  return (
    <section className="card" aria-labelledby="product-images-title">
      <h2 id="product-images-title">{tr('product.images.title')}</h2>
      <p className="hint">{tr('product.images.hint')}</p>
      {images.length === 0 ? <p className="hint">{tr('product.images.empty')}</p> : null}
      {images.length === 0 ? null : (
        <ol className="pictures" aria-label={tr('product.images.list')}>
          {images.map((image, index) => (
            <PictureRow
              key={image.id}
              image={image}
              n={index + 1}
              first={index === 0}
              last={index === images.length - 1}
              action={action}
              onAlt={(alt) => change(() => api.products.updateImage(store.id, product.id, image.id, alt), 'product.images.saved')}
              onMove={(by) => move(index, by)}
              onRemove={() => change(() => api.products.detachImage(store.id, product.id, image.id), 'product.images.removed')}
            />
          ))}
        </ol>
      )}
      <ErrorNotice error={action.error} />
      <PictureLibrary
        attached={images}
        full={images.length >= MOST_PICTURES}
        busy={action.busy}
        onAttach={(mediaId) => change(() => api.products.attachImage(store.id, product.id, { mediaId }), 'product.images.added')}
      />
    </section>
  );
}

interface RowProps {
  readonly image: ProductImage;
  readonly n: number;
  readonly first: boolean;
  readonly last: boolean;
  readonly action: Action;
  readonly onAlt: (alt: { readonly altAr: string; readonly altEn: string }) => Promise<boolean>;
  readonly onMove: (by: number) => Promise<boolean>;
  readonly onRemove: () => Promise<boolean>;
}

function PictureRow({ image, n, first, last, action, onAlt, onMove, onRemove }: RowProps): ReactElement {
  const { tr } = usePanel();
  const [altAr, setAltAr] = useState(image.altAr);
  const [altEn, setAltEn] = useState(image.altEn);
  const changed = altAr !== image.altAr || altEn !== image.altEn;
  return (
    <li>
      <img src={image.src} alt={altAr === '' && altEn === '' ? tr('product.images.picture', { n }) : altAr === '' ? altEn : altAr} width={96} height={96} loading="lazy" />
      <div>
        <TextField label={tr('product.images.alt.ar', { n })} value={altAr} onChange={setAltAr} lang="ar" dir="rtl" />
        <TextField label={tr('product.images.alt.en', { n })} value={altEn} onChange={setAltEn} lang="en" dir="ltr" />
        <div className="row">
          <button type="button" className="bordered" disabled={action.busy || !changed} onClick={() => void onAlt({ altAr, altEn })}>
            {tr('product.images.alt.save', { n })}
          </button>
          <button type="button" className="bordered" disabled={action.busy || first} onClick={() => void onMove(-1)}>
            {tr('product.images.up', { n })}
          </button>
          <button type="button" className="bordered" disabled={action.busy || last} onClick={() => void onMove(1)}>
            {tr('product.images.down', { n })}
          </button>
          <button type="button" className="bordered danger" disabled={action.busy} onClick={() => void onRemove()}>
            {tr('product.images.remove', { n })}
          </button>
        </div>
      </div>
    </li>
  );
}
