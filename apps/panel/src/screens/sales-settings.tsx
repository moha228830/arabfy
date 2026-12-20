// The sales settings in one screen (spec 10, 13): the settings of orders, the cash fee and the delivery zones,
// the coupons and the numbers blocked from ordering.
import type { ReactElement } from 'react';
import { usePanel } from '../ui/context.tsx';
import { PageHead } from '../ui/parts.tsx';
import { BlocklistSection } from './blocklist.tsx';
import { CouponsSection } from './coupons.tsx';
import { OrderSettingsSection } from './order-settings.tsx';
import { ZonesSection } from './zones.tsx';

export function SalesSettingsScreen(): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr('settings.title')} />
      <OrderSettingsSection />
      <ZonesSection />
      <CouponsSection />
      <BlocklistSection />
    </>
  );
}
