// A product's variants (spec 9.1): one is made for each combination of the saved options at a base price,
// then each one's price, price before discount and SKU can be changed. Prices are typed in major units and
// travel as minor-unit digit strings, with no floating point anywhere.
import { useState, type ReactElement } from 'react';
import type { VariantChange } from '../api/api.ts';
import type { Product, Variant } from '../api/schemas.ts';
import { digitsOf, majorToMinor, minorToMajor } from '../lib/money.ts';
import { pick } from '../lib/i18n.ts';
import { TextField } from '../ui/fields.tsx';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';

interface Row {
  readonly price: string;
  readonly compare: string;
  readonly sku: string;
}

const rowOf = (variant: Variant, digits: number): Row => ({
  price: minorToMajor(variant.priceMinor, digits),
  compare: variant.compareAtMinor === null ? '' : minorToMajor(variant.compareAtMinor, digits),
  sku: variant.sku ?? '',
});

const rowsOf = (product: Product): Readonly<Record<string, Row>> => {
  const digits = digitsOf(product.currency);
  return Object.fromEntries(product.variants.map((variant) => [variant.id, rowOf(variant, digits)]));
};

export function VariantsPanel({ product, onSaved }: { readonly product: Product; readonly onSaved: (product: Product) => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const digits = digitsOf(product.currency);
  const [base, setBase] = useState('');
  const [baseInvalid, setBaseInvalid] = useState(false);
  const [rows, setRows] = useState<Readonly<Record<string, Row>>>(() => rowsOf(product));
  const [pricesInvalid, setPricesInvalid] = useState(false);
  const generate = useAction();
  const save = useAction();
  const switching = useAction();
  const gaps = { currency: product.currency };

  async function generateAll(): Promise<void> {
    const priceMinor = majorToMinor(base, digits);
    if (priceMinor === undefined) {
      setBaseInvalid(true);
      return;
    }
    const made = await generate.run(() => api.products.generateVariants(store.id, product.id, { priceMinor }));
    if (made === undefined) return;
    notify(tr('variants.generated'));
    setRows(rowsOf(made));
    onSaved(made);
  }

  async function savePrices(): Promise<void> {
    const changes: { readonly variant: Variant; readonly body: VariantChange }[] = [];
    for (const variant of product.variants) {
      const row = rows[variant.id] ?? rowOf(variant, digits);
      const priceMinor = majorToMinor(row.price, digits);
      const compare = row.compare.trim() === '' ? null : majorToMinor(row.compare, digits);
      if (priceMinor === undefined || compare === undefined) {
        setPricesInvalid(true);
        return;
      }
      const sku = row.sku.trim() === '' ? null : row.sku.trim();
      const body: VariantChange = {
        ...(priceMinor === variant.priceMinor ? {} : { priceMinor }),
        ...(compare === variant.compareAtMinor ? {} : { compareAtMinor: compare }),
        ...(sku === variant.sku ? {} : { sku }),
      };
      if (Object.keys(body).length > 0) changes.push({ variant, body });
    }
    setPricesInvalid(false);
    if (changes.length === 0) {
      notify(tr('variants.nochange'));
      return;
    }
    const saved = await save.run(async () => {
      let latest: Product | undefined;
      for (const { variant, body } of changes) latest = await api.products.updateVariant(store.id, product.id, variant.id, body);
      return latest;
    });
    if (saved === undefined) return;
    notify(tr('variants.saved'));
    setRows(rowsOf(saved));
    onSaved(saved);
  }

  /** Takes one combination off sale, or puts it back: at once, since it is a choice and not a figure to review. */
  async function switchOn(variant: Variant, on: boolean): Promise<void> {
    const saved = await switching.run(() => api.products.updateVariant(store.id, product.id, variant.id, { disabled: !on }));
    if (saved === undefined) return;
    notify(tr(on ? 'variants.switched.on' : 'variants.switched.off'));
    onSaved(saved);
  }

  const edit = (id: string, change: Partial<Row>): void => {
    setPricesInvalid(false);
    setRows((was) => {
      const variant = product.variants.find((v) => v.id === id);
      const current = was[id] ?? (variant === undefined ? { price: '', compare: '', sku: '' } : rowOf(variant, digits));
      return { ...was, [id]: { ...current, ...change } };
    });
  };

  return (
    <section className="card" aria-labelledby="variants-title">
      <h2 id="variants-title">{tr('variants.title')}</h2>
      <p className="hint">{tr('variants.generate.hint')}</p>
      <div className="row">
        <TextField label={tr('variants.base', gaps)} value={base} onChange={(value) => { setBase(value); setBaseInvalid(false); }} dir="ltr" inputMode="decimal" error={baseInvalid ? tr('variants.price.invalid') : undefined} />
        <button type="button" className="bordered" disabled={generate.busy} onClick={() => void generateAll()}>
          {tr('variants.generate')}
        </button>
      </div>
      <ErrorNotice error={generate.error} />
      {product.variants.length === 0 ? (
        <Empty hint={tr('variants.empty')} />
      ) : (
        <>
          <div className="table-wrap">
            <table aria-label={tr('variants.table')}>
              <thead>
                <tr>
                  <th scope="col">{tr('variants.col.name')}</th>
                  <th scope="col">{tr('variants.col.price', gaps)}</th>
                  <th scope="col">{tr('variants.col.compare', gaps)}</th>
                  <th scope="col">{tr('variants.col.sku')}</th>
                  <th scope="col">{tr('variants.col.on')}</th>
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
                        <input aria-label={tr('variants.price', { name })} inputMode="decimal" dir="ltr" value={row.price} aria-invalid={pricesInvalid && majorToMinor(row.price, digits) === undefined ? true : undefined} onChange={(event) => edit(variant.id, { price: event.target.value })} />
                      </td>
                      <td>
                        <input aria-label={tr('variants.compare', { name })} inputMode="decimal" dir="ltr" value={row.compare} aria-invalid={pricesInvalid && row.compare.trim() !== '' && majorToMinor(row.compare, digits) === undefined ? true : undefined} onChange={(event) => edit(variant.id, { compare: event.target.value })} />
                      </td>
                      <td>
                        <input aria-label={tr('variants.sku', { name })} dir="ltr" value={row.sku} onChange={(event) => edit(variant.id, { sku: event.target.value })} />
                      </td>
                      <td>
                        <input type="checkbox" aria-label={tr('variants.on', { name })} checked={!variant.disabled} disabled={switching.busy} onChange={(event) => void switchOn(variant, event.target.checked)} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pricesInvalid ? (
            <p className="notice error" role="alert">
              {tr('variants.price.invalid')}
            </p>
          ) : null}
          <ErrorNotice error={save.error} />
          <ErrorNotice error={switching.error} />
          <div className="row">
            <button type="button" className="primary" disabled={save.busy} onClick={() => void savePrices()}>
              {tr('variants.save')}
            </button>
          </div>
        </>
      )}
    </section>
  );
}
