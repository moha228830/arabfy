// The products running low (spec 13.4): the list the home's card opens. It reads the same overview as the card, so
// the number on the card and the rows here are one answer; each row opens its product.
import type { ReactElement } from 'react';
import { pick } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';

/** The server's default alert level for a product that has none (src/modules/overview/domain/overview.ts). */
const DEFAULT_THRESHOLD = 3;

export function LowStockScreen(): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const overview = useLoad(() => api.overview.get(store.id), `low:${store.id}`);
  return (
    <>
      <PageHead title={tr('lowstock.title')} />
      <p className="hint">{tr('lowstock.hint', { threshold: DEFAULT_THRESHOLD })}</p>
      <Loaded loader={overview}>
        {({ lowStock }) =>
          lowStock.items.length === 0 ? (
            <Empty title={tr('lowstock.empty')} hint={tr('lowstock.empty.hint')} />
          ) : (
            <>
              <div className="table-wrap">
                <table aria-label={tr('lowstock.table')}>
                  <thead>
                    <tr>
                      <th scope="col">{tr('lowstock.col.product')}</th>
                      <th scope="col">{tr('lowstock.col.available')}</th>
                      <th scope="col">{tr('lowstock.col.threshold')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lowStock.items.map((item) => {
                      const variant = pick(lang, item.variantTitleAr, item.variantTitleEn);
                      return (
                        <tr key={item.variantId}>
                          <td>
                            <a href={hashOf({ screen: 'product', storeId: store.id, productId: item.productId })}>{pick(lang, item.productTitleAr, item.productTitleEn)}</a>
                            {variant === '' ? null : <div className="hint">{variant}</div>}
                          </td>
                          <td>{item.available === 0 ? <span className="pill fail">{tr('lowstock.gone')}</span> : item.available}</td>
                          <td>{item.threshold}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {lowStock.count > lowStock.items.length ? <p className="hint">{tr('lowstock.more', { shown: lowStock.items.length, count: lowStock.count })}</p> : null}
            </>
          )
        }
      </Loaded>
    </>
  );
}
