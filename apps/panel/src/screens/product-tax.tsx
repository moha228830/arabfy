// A product's tax class (spec 18.8): taxable, or exempt from tax. Shown only for a store that is registered, since for any other
// the class changes nothing. It saves on its own, as the class lives beside the product and not in its record.
import { useState, type ReactElement } from 'react';
import type { TaxClass } from '../api/tax-api.ts';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField } from '../ui/fields.tsx';
import { ErrorNotice, Loaded } from '../ui/parts.tsx';
import { useAction } from '../ui/use-action.ts';
import { useLoad } from '../ui/use-load.ts';

export function ProductTaxClass({ productId }: { readonly productId: string }): ReactElement | null {
  const { api } = usePanel();
  const store = useStore();
  // A member who may not read the settings is not shown the class: the answer is the same as for a store that charges no tax.
  const state = useLoad(async () => {
    const registered = await api.tax.settings(store.id).then((settings) => settings.registered, () => false);
    return { registered, taxClass: registered ? await api.tax.productClass(store.id, productId) : 'standard' };
  }, `${store.id}|${productId}`);
  return <Loaded loader={state}>{(found) => (found.registered ? <ClassForm productId={productId} initial={found.taxClass} /> : <></>)}</Loaded>;
}

function ClassForm({ productId, initial }: { readonly productId: string; readonly initial: TaxClass }): ReactElement {
  const { api, tr, notify } = usePanel();
  const store = useStore();
  const action = useAction();
  const [shown, setShown] = useState<TaxClass>(initial);
  async function choose(value: string): Promise<void> {
    const taxClass: TaxClass = value === 'exempt' ? 'exempt' : 'standard';
    const was = shown;
    setShown(taxClass);
    const done = await action.run(async () => {
      await api.tax.setProductClass(store.id, productId, taxClass);
      return true;
    });
    if (done === true) notify(tr('tax.product.saved'));
    else setShown(was);
  }
  return (
    <section className="card" aria-label={tr('tax.product.title')}>
      <h2>{tr('tax.product.title')}</h2>
      <SelectField label={tr('tax.product.class')} value={shown} onChange={(value) => void choose(value)}>
        <option value="standard">{tr('tax.class.standard')}</option>
        <option value="exempt">{tr('tax.class.exempt')}</option>
      </SelectField>
      <ErrorNotice error={action.error} />
    </section>
  );
}
