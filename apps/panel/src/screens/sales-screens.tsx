// The three screens that used to be stacked in the sales settings (UI-17): the discounts, the shipping and the payment,
// each with its own address, its own place in the menu and its own tile on the home.
import type { ReactElement } from 'react';
import { usePanel } from '../ui/context.tsx';
import { PageHead } from '../ui/parts.tsx';
import { PaymentMethodsSection } from './payment-methods.tsx';
import { CouponsSection } from './coupons.tsx';
import { OrderSettingsSection } from './order-settings.tsx';
import { CarrierCashSection } from './carrier-cash.tsx';
import { PickupSection } from './pickup.tsx';
import { ZonesSection } from './zones.tsx';

export function DiscountsScreen(): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr('discounts.title')} />
      <CouponsSection />
    </>
  );
}

export function ShippingScreen(): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr('shipping.title')} />
      <ZonesSection />
      <PickupSection />
      <CarrierCashSection />
    </>
  );
}

export function PaymentScreen(): ReactElement {
  const { tr } = usePanel();
  return (
    <>
      <PageHead title={tr('payment.title')} />
      <OrderSettingsSection part="payment" />
      <PaymentMethodsSection />
    </>
  );
}
