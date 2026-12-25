// The details of each variant that are not its price (spec 18.5): what it costs the merchant (never shown to a shopper),
// its barcode, its weight in grams and the picture it shows of its own; and the way to its stock history.
import { useState, type ReactElement } from 'react';
import type { VariantChange } from '../api/api.ts';
import type { Product, Variant } from '../api/schemas.ts';
import { pick } from '../lib/i18n.ts';
import { digitsOf, majorToMinor, minorToMajor, normaliseNumber } from '../lib/money.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

interface Row {
  readonly cost: string;
  readonly barcode: string;
  readonly weight: string;
  readonly image: string;
}

const rowOf = (variant: Variant, digits: number): Row => ({
  cost: variant.costMinor === null ? '' : minorToMajor(variant.costMinor, digits),
  barcode: variant.barcode,
  weight: variant.weightGrams === null ? '' : String(variant.weightGrams),
  image: variant.imageId ?? '',
});

export function VariantExtras({ product, onSaved }: { readonly product: Product; readonly onSaved: (product: Product) => void }): ReactElement | null {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const digits = digitsOf(product.currency);
  const [rows, setRows] = useState<Readonly<Record<string, Row>>>(() => Object.fromEntries(product.variants.map((v) => [v.id, rowOf(v, digits)])));
  const [invalid, setInvalid] = useState(false);
  const action = useAction();
  if (product.variants.length === 0) return null;
  const gaps = { currency: product.currency };

  const edit = (id: string, patch: Partial<Row>): void => {
    setInvalid(false);
    setRows((was) => ({ ...was, [id]: { ...(was[id] ?? { cost: '', barcode: '', weight: '', image: '' }), ...patch } }));
  };

  async function save(): Promise<void> {
    const changes: { readonly id: string; readonly body: VariantChange }[] = [];
    for (const variant of product.variants) {
      const row = rows[variant.id] ?? rowOf(variant, digits);
      const cost = row.cost.trim() === '' ? null : majorToMinor(row.cost, digits);
      const weightText = normaliseNumber(row.weight);
      const weight = weightText === '' ? null : /^\d{1,7}$/u.test(weightText) ? Number(weightText) : undefined;
      if (cost === undefined || weight === undefined) { setInvalid(true); return; }
      const image = row.image === '' ? null : row.image;
      const body: VariantChange = {
        ...(cost === variant.costMinor ? {} : { costMinor: cost }),
        ...(row.barcode.trim() === variant.barcode ? {} : { barcode: row.barcode.trim() }),
        ...(weight === variant.weightGrams ? {} : { weightGrams: weight }),
        ...(image === variant.imageId ? {} : { imageId: image }),
      };
      if (Object.keys(body).length > 0) changes.push({ id: variant.id, body });
    }
    if (changes.length === 0) { notify(tr('variants.nochange')); return; }
    const saved = await action.run(async () => {
      let latest: Product | undefined;
      for (const { id, body } of changes) latest = await api.products.updateVariant(store.id, product.id, id, body);
      return latest;
    });
    if (saved === undefined) return;
    notify(tr('variantx.saved'));
    onSaved(saved);
  }

  return (
    <section className="card" aria-labelledby="variantx-title">
      <h2 id="variantx-title">{tr('variantx.title')}</h2>
      <p className="hint">{tr('variantx.hint')}</p>
      <div className="table-wrap">
        <table aria-label={tr('variantx.title')}>
          <thead>
            <tr>
              <th scope="col">{tr('variants.col.name')}</th>
              <th scope="col">{tr('variantx.col.cost', gaps)}</th>
              <th scope="col">{tr('variantx.col.barcode')}</th>
              <th scope="col">{tr('variantx.col.weight')}</th>
              <th scope="col">{tr('variantx.col.image')}</th>
              <th scope="col">{tr('variantx.col.history')}</th>
            </tr>
          </thead>
          <tbody>
            {product.variants.map((variant) => {
              const row = rows[variant.id] ?? rowOf(variant, digits);
              const name = pick(lang, variant.titleAr, variant.titleEn);
              return (
                <tr key={variant.id}>
                  <th scope="row">{name}</th>
                  <td>
                    <input aria-label={tr('variantx.cost', { name })} inputMode="decimal" dir="ltr" value={row.cost} onChange={(event) => edit(variant.id, { cost: event.target.value })} />
                  </td>
                  <td>
                    <input aria-label={tr('variantx.barcode', { name })} dir="ltr" maxLength={80} value={row.barcode} onChange={(event) => edit(variant.id, { barcode: event.target.value })} />
                  </td>
                  <td>
                    <input aria-label={tr('variantx.weight', { name })} inputMode="numeric" dir="ltr" value={row.weight} onChange={(event) => edit(variant.id, { weight: event.target.value })} />
                  </td>
                  <td>
                    <select aria-label={tr('variantx.picture', { name })} value={row.image} onChange={(event) => edit(variant.id, { image: event.target.value })}>
                      <option value="">{tr('variantx.image.none')}</option>
                      {product.images.map((image, index) => (
                        <option key={image.id} value={image.id}>
                          {tr('variantx.image.n', { n: index + 1 })}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <a className="btn" href={hashOf({ screen: 'stock-history', storeId: store.id, productId: product.id, variantId: variant.id })}>
                      {tr('variantx.history')}
                    </a>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {invalid ? (
        <p className="notice error" role="alert">
          {tr('variantx.invalid')}
        </p>
      ) : null}
      <ErrorNotice error={action.error} />
      <div className="row">
        <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
          {action.busy ? tr('state.saving') : tr('variantx.save')}
        </button>
      </div>
    </section>
  );
}
