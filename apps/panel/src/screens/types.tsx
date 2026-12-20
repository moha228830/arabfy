// The content types of the store (spec 9.4): the list, each with the way to its entries and to its definition.
import type { ReactElement } from 'react';
import type { ContentType } from '../api/schemas.ts';
import { pick } from '../lib/i18n.ts';
import { hashOf } from '../lib/router.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { Empty, Loaded, PageHead } from '../ui/parts.tsx';
import { useLoad } from '../ui/use-load.ts';

export { TypeScreen } from './type-form.tsx';

export function ContentScreen(): ReactElement {
  const { api, lang, tr } = usePanel();
  const store = useStore();
  const types = useLoad<readonly ContentType[]>(() => api.content.types(store.id), store.id);
  return (
    <>
      <PageHead title={tr('content.title')}>
        <a className="btn primary" href={hashOf({ screen: 'type-new', storeId: store.id })}>
          {tr('content.new')}
        </a>
      </PageHead>
      <Loaded loader={types}>
        {(list) =>
          list.length === 0 ? (
            <Empty title={tr('content.empty')} hint={tr('content.empty.hint')} />
          ) : (
            <div className="table-wrap">
              <table aria-label={tr('content.table')}>
                <thead>
                  <tr>
                    <th scope="col">{tr('content.col.name')}</th>
                    <th scope="col">{tr('content.col.handle')}</th>
                    <th scope="col">{tr('content.col.fields')}</th>
                    <th scope="col">{tr('content.col.entries')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((type) => (
                    <tr key={type.handle}>
                      <td>
                        <a href={hashOf({ screen: 'entries', storeId: store.id, handle: type.handle })}>{pick(lang, type.nameAr, type.nameEn)}</a>
                      </td>
                      <td dir="ltr">{type.handle}</td>
                      <td>{type.fields.length}</td>
                      <td>{type.entryCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </Loaded>
    </>
  );
}
