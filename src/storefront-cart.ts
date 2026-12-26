// The storefront's cart reader (spec 10.1, 11.6): checkout owns the cart, the themes
// module renders it, and this is where the two meet. The cart is read in the shopper's
// language into plain data, so the render worker never reads a cart itself.
import type { CartReader, CartSnapshot } from './modules/themes/index.ts';
import type { StorefrontCheckout } from './modules/checkout/index.ts';

const NOTICE_CODES = {
  'checkout.cart_line_removed_unavailable': 'line_removed_unavailable',
  'checkout.cart_line_removed_sold_out': 'line_removed_sold_out',
  'checkout.cart_quantity_capped': 'quantity_capped',
  'checkout.cart_addons_changed': 'addons_changed',
} as const;

/** Minor units as a number, the way the theme's other prices are (a price too large for a number does not occur in a cart). */
const minor = (amount: string): number => Number(amount);

export function createCartReader(checkout: Pick<StorefrontCheckout, 'readCart'>): CartReader {
  return {
    async read({ subdomain, token, locale }): Promise<CartSnapshot> {
      const { cart } = await checkout.readCart({ subdomain, token });
      const pick = (ar: string, en: string): string => {
        const [first, second] = locale === 'ar' ? [ar, en] : [en, ar];
        return first.trim() === '' ? second : first;
      };
      return {
        itemCount: cart.itemCount,
        currency: cart.currency,
        totalPrice: minor(cart.subtotalMinor),
        items: cart.lines.map((line) => ({
          variantId: line.variantId,
          productHandle: line.productHandle,
          title: pick(line.titleAr, line.titleEn),
          variantTitle: pick(line.variantTitleAr, line.variantTitleEn),
          imageSrc: line.imageSrc ?? undefined,
          price: minor(line.unitPriceMinor),
          linePrice: minor(line.lineTotalMinor),
          quantity: line.quantity,
          key: line.key,
          note: line.note,
          addons: line.addons.map((a) => ({ group: pick(a.groupNameAr, a.groupNameEn), name: pick(a.nameAr, a.nameEn), price: minor(a.deltaMinor) })),
          unit: pick(line.unitAr, line.unitEn),
          minQuantity: line.minQuantity,
          maxQuantity: line.maxQuantity,
          quantityStep: line.quantityStep,
          preorder: line.preorder,
          preorderExpectedOn: line.preorderExpectedOn ?? undefined,
        })),
        notices: cart.notices.map((notice) => ({ code: NOTICE_CODES[notice.code], variantId: notice.variantId, title: pick(notice.titleAr, notice.titleEn), ...(notice.max === undefined ? {} : { max: notice.max }) })),
      };
    },
  };
}
