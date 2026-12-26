// The apps of this program (spec 18.4): a fixed list, in code. There is no way to add one at run time, and nothing a merchant
// uploads is ever run. A new app is a new folder here, a line below, and its manifest.
import { moyasar } from './moyasar/moyasar.ts';
import { myfatoorah } from './myfatoorah/myfatoorah.ts';
import { paymob } from './paymob/paymob.ts';
import type { PaymentApp } from './types.ts';

export const PAYMENT_APPS: readonly PaymentApp[] = [moyasar, paymob, myfatoorah];
