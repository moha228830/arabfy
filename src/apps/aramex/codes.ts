// What the update codes of Aramex's tracking (`TrackingResult.UpdateCode`) mean to us (spec 18.7.1). A code in this table is a fact;
// a code that is not here says nothing and is never guessed. This table is written from the tracking codes Aramex publishes as
// they were known when the app was written and has NOT been checked against a real account: it is checked in the first live trial,
// and Aramex is not switched on for a live store before that. Adding a code is one line here and one in the spec.
import type { TrackingFact } from '../../modules/orders/index.ts';

export const ARAMEX_UPDATE_FACTS: Readonly<Record<string, Exclude<TrackingFact, 'cash_collected'>>> = {
  SH001: 'picked_up',
  SH003: 'out_for_delivery',
  SH005: 'delivered',
  SH006: 'delivered',
};
