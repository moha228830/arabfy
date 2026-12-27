// The tax and invoices screen (spec 18.8): the store's tax settings, then the invoices and the credit notes it has issued.
import type { ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { PageHead } from '../ui/parts.tsx';
import { TaxDocumentsSection } from './tax-documents.tsx';
import { TaxSettingsSection } from './tax-settings.tsx';
import { ZatcaSection } from './zatca.tsx';

export function TaxScreen(): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  // The documents are read with the orders: a staff member who may only read the settings sees the settings.
  const mayReadOrders = store.role === 'owner' || store.scopes.includes('read_orders');
  return (
    <>
      <PageHead title={tr('tax.title')} />
      <TaxSettingsSection />
      <ZatcaSection />
      {mayReadOrders ? <TaxDocumentsSection /> : null}
    </>
  );
}
