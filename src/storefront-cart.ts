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

/** The points an order of this cart would earn (spec 18.14); nothing where there is no programme. */
export type CartPoints = (input: { readonly subdomain: string; readonly amountMinor: bigint; readonly currency: string }) => Promise<number>;

export function createCartReader(checkout: Pick<StorefrontCheckout, 'readCart'>, points?: CartPoints): CartReader {
  return {
    async read({ subdomain, token, locale }): Promise<CartSnapshot> {
      const { cart } = await checkout.readCart({ subdomain, token });
      const pick = (ar: string, en: string): string => {
        const [first, second] = locale === 'ar' ? [ar, en] : [en, ar];
        return first.trim() === '' ? second : first;
      };
      // The line about points never stands between a shopper and their cart.
      const earned = cart.lines.length === 0 ? 0 : await points?.({ subdomain, amountMinor: BigInt(cart.subtotalMinor), currency: cart.currency }).catch(() => 0);
      return {
        ...(earned === undefined || earned === 0 ? {} : { loyaltyPoints: earned }),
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
