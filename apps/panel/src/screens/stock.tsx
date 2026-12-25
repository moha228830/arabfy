// Stock per variant and location (spec 9.1, 9.2). A box left empty on every location means the store does not
// track that variant: it can always be bought. A number is the quantity available there.
import { useState, type ReactElement } from 'react';
import { ApiError } from '../api/http.ts';
import type { Location, Product, StockView } from '../api/schemas.ts';
import { pick } from '../lib/i18n.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

interface Data {
  readonly locations: readonly Location[];
  readonly views: Readonly<Record<string, StockView>>;
}

type Boxes = Readonly<Record<string, string>>;
const keyOf = (variantId: string, locationId: string): string => `${variantId}|${locationId}`;
const WHOLE = /^[0-9]{1,9}$/u;

function boxesOf(product: Product, data: Data): Boxes {
  const boxes: Record<string, string> = {};
  for (const variant of product.variants) {
    for (const location of data.locations) {
      const level = data.views[variant.id]?.levels.find((l) => l.locationId === location.id);
      boxes[keyOf(variant.id, location.id)] = level === undefined ? '' : String(level.available);
    }
  }
  return boxes;
}

/** Changes whenever any count was changed by someone: the table starts again from the numbers that are there. */
const versionsOf = (data: Data): string => Object.values(data.views).flatMap((view) => view.levels.map((l) => l.version)).join(',');

export function StockPanel({ product }: { readonly product: Product }): ReactElement {
  const { api } = usePanel();
  const store = useStore();
  const ids = product.variants.map((v) => v.id).join(',');
  const data = useLoad<Data>(async () => {
    const [locations, views] = await Promise.all([api.stock.locations(store.id), Promise.all(product.variants.map((v) => api.stock.get(store.id, v.id)))]);
    return { locations, views: Object.fromEntries(views.map((view) => [view.variantId, view])) };
  }, `${store.id}|${product.id}|${ids}`);
  const { tr } = usePanel();
  return (
    <section className="card" aria-labelledby="stock-title">
      <h2 id="stock-title">{tr('stock.title')}</h2>
      {product.variants.length === 0 ? (
        <Empty hint={tr('stock.none')} />
      ) : (
        <Loaded loader={data}>{(loaded) => <StockTable key={`${ids}|${versionsOf(loaded)}`} product={product} data={loaded} onSaved={data.reload} />}</Loaded>
      )}
    </section>
  );
}

function StockTable({ product, data, onSaved }: { readonly product: Product; readonly data: Data; readonly onSaved: () => void }): ReactElement {
  const { api, lang, tr, notify } = usePanel();
  const store = useStore();
  const [boxes, setBoxes] = useState<Boxes>(() => boxesOf(product, data));
  const [invalid, setInvalid] = useState(false);
  const action = useAction();
  const locationName = (location: Location): string => (location.isDefault ? tr('stock.location.main') : location.name);

  /** Writes every box that changed. A count the page has read is changed by the difference, against the version it read: a sale made since is not undone. */
  async function writeAll(): Promise<void> {
    for (const variant of product.variants) {
      const before = data.views[variant.id];
      const wanted = data.locations.map((location) => ({ location, text: (boxes[keyOf(variant.id, location.id)] ?? '').trim() }));
      if (wanted.every((w) => w.text === '')) {
        if ((before?.levels.length ?? 0) > 0) await api.stock.untrack(store.id, variant.id);
        continue;
      }
      for (const { location, text } of wanted) {
        const level = before?.levels.find((l) => l.locationId === location.id);
        if (text === '' || (level !== undefined && String(level.available) === text)) continue;
        if (level === undefined) await api.stock.set(store.id, variant.id, { locationId: location.id, available: Number(text) });
        else await api.stock.adjust(store.id, variant.id, { locationId: location.id, delta: Number(text) - level.available, expectedVersion: level.version });
      }
    }
  }

  async function save(): Promise<void> {
    for (const box of Object.values(boxes)) {
      if (box.trim() !== '' && !WHOLE.test(box.trim())) {
        setInvalid(true);
        return;
      }
    }
    setInvalid(false);
    const done = await action.run(async () => {
      try {
        await writeAll();
        return true;
      } catch (failure) {
        if (failure instanceof ApiError && failure.code === 'catalog.stock_stale') return false;
        throw failure;
      }
    });
    if (done === undefined) return;
    if (!done) {
      // The count moved while the page was open: show what is there now, and the person decides again.
      notify(tr('stock.stale'));
      onSaved();
      return;
    }
    notify(tr('stock.saved'));
    onSaved();
  }

  return (
    <>
      <p className="hint">{tr('stock.hint')}</p>
      <div className="table-wrap">
        <table aria-label={tr('stock.table')}>
          <thead>
            <tr>
              <th scope="col">{tr('stock.col.variant')}</th>
              {data.locations.map((location) => (
                <th scope="col" key={location.id}>
                  {locationName(location)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {product.variants.map((variant) => {
              const name = pick(lang, variant.titleAr, variant.titleEn);
              return (
                <tr key={variant.id}>
                  <th scope="row">{name}</th>
                  {data.locations.map((location) => {
                    const key = keyOf(variant.id, location.id);
                    const text = boxes[key] ?? '';
                    return (
                      <td key={location.id}>
                        <input
                          aria-label={tr('stock.input', { name, location: locationName(location) })}
                          inputMode="numeric"
                          dir="ltr"
                          placeholder={tr('stock.unlimited')}
                          value={text}
                          aria-invalid={invalid && text.trim() !== '' && !WHOLE.test(text.trim()) ? true : undefined}
                          onChange={(event) => { setInvalid(false); setBoxes((was) => ({ ...was, [key]: event.target.value })); }}
                        />
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {invalid ? (
        <p className="notice error" role="alert">
          {tr('stock.invalid')}
        </p>
      ) : null}
      <ErrorNotice error={action.error} />
      <div className="row">
        <button type="button" className="primary" disabled={action.busy} onClick={() => void save()}>
          {tr('stock.save')}
        </button>
      </div>
    </>
  );
}
