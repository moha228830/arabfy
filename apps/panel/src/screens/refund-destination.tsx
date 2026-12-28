// Where a refund goes when a gift card paid part of the order (spec 18.14). Drawn only when the ledger says some of
// what is refundable came from a card; by default the money goes back the way it came.
import type { ReactElement } from 'react';
import { usePanel, useStore } from '../ui/context.tsx';
import { SelectField } from '../ui/fields.tsx';
import { useLoad } from '../ui/use-load.ts';

export type RefundTo = 'original' | 'gift_card';

export function RefundDestination({ orderId, value, onChange }: { readonly orderId: string; readonly value: RefundTo; readonly onChange: (value: RefundTo) => void }): ReactElement | null {
  const { api, tr } = usePanel();
  const store = useStore();
  const ledger = useLoad(() => api.orders.payments(store.id, orderId), `refund-to|${store.id}|${orderId}`);
  if (ledger.load.state !== 'ready' || BigInt(ledger.load.data.giftRefundableMinor) === 0n) return null;
  return (
    <SelectField label={tr('gc.refund_to')} value={value} onChange={(v) => onChange(v === 'gift_card' ? 'gift_card' : 'original')}>
      <option value="original">{tr('gc.refund_to.original')}</option>
      <option value="gift_card">{tr('gc.refund_to.gift_card')}</option>
    </SelectField>
  );
}
