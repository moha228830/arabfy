// The settings of selling that are not discounts, shipping or payment (spec 10, 13): the settings of orders, the
// numbers blocked from ordering, and the erasure of a customer's data.
import type { ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { PageHead } from '../ui/parts.tsx';
import { BlocklistSection } from './blocklist.tsx';
import { ErasureSection } from './erasure.tsx';
import { OrderSettingsSection } from './order-settings.tsx';

export function SalesSettingsScreen(): ReactElement {
  const { tr } = usePanel();
  const store = useStore();
  return (
    <>
      <PageHead title={tr('settings.title')} />
      <OrderSettingsSection part="orders" />
      <BlocklistSection />
      {store.role === 'owner' ? <ErasureSection /> : null}
    </>
  );
}
