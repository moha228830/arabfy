// The apps of this program (spec 18.4): a fixed list, in code. There is no way to add one at run time, and nothing a merchant
// uploads is ever run. A new app is a new folder here, a line below, and its manifest.
import { aramex } from './aramex/aramex.ts';
import { bosta } from './bosta/bosta.ts';
import { moyasar } from './moyasar/moyasar.ts';
import { myfatoorah } from './myfatoorah/myfatoorah.ts';
import { oto } from './oto/oto.ts';
import { paymob } from './paymob/paymob.ts';
import { zatca } from './zatca/zatca.ts';
import { googleTag, metaPixel, snapPixel, tiktokPixel } from './pixels/pixels.ts';
import { whatsapp } from './whatsapp/whatsapp.ts';
import type { NotificationApp, PaymentApp, ShippingApp, TaxInvoiceApp, TrackingApp } from './types.ts';

export const PAYMENT_APPS: readonly PaymentApp[] = [moyasar, paymob, myfatoorah];

/** The carriers (spec 18.7.1). The fake carrier of the orders module is for tests and is not here. */
export const SHIPPING_APPS: readonly ShippingApp[] = [bosta, aramex, oto];

/** The tax invoice apps (spec 18.9): ZATCA's phase 2 for Saudi stores. */
export const TAX_INVOICE_APPS: readonly TaxInvoiceApp[] = [zatca];

/** The pixels (spec 18.16). */
export const PIXEL_APPS: readonly TrackingApp[] = [metaPixel, tiktokPixel, snapPixel, googleTag];

/** The messaging apps (spec 18.16). */
export const NOTIFICATION_APPS: readonly NotificationApp[] = [whatsapp];
