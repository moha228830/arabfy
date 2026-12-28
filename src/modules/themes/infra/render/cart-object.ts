// The `cart` a template reads (docs/spec/theme-liquid.md): the shopper's cart as the
// request carried it, plain data, no loading. Money is an integer in minor units, like
// every other price a template sees. A request with no cart is an empty cart.
import type { CartSnapshot } from '../../domain/render-types.ts';
import type { Obj } from './theme-files.ts';

/** `taxes_included` is the shop's: whether the prices on the cart already hold the tax (spec 18.8). There is no `total_tax`: delivery is not known on the cart page. */
export function cartObject(cart: CartSnapshot | undefined, shopCurrency: string, taxesIncluded: boolean): Obj {
  if (cart === undefined) return { item_count: 0, items: [], total_price: 0, currency: shopCurrency, taxes_included: taxesIncluded, notices: [] };
  return {
    item_count: cart.itemCount,
    items: cart.items.map((item) => ({
      id: item.variantId,
      // Unique per line: the variant for a plain line, the variant and a short key for a line with add-ons or a note.
      key: item.key,
      variant_id: item.variantId,
      product_handle: item.productHandle,
      title: item.title,
      variant_title: item.variantTitle,
      url: `/products/${encodeURIComponent(item.productHandle)}`,
      image: item.imageSrc === undefined ? undefined : { src: item.imageSrc, alt: item.title, width: undefined, height: undefined },
      price: item.price,
      line_price: item.linePrice,
      quantity: item.quantity,
      note: item.note,
      addons: item.addons.map((a) => ({ group: a.group, name: a.name, price: a.price })),
      has_addons: item.addons.length > 0,
      unit: item.unit,
      min_quantity: item.minQuantity,
      max_quantity: item.maxQuantity,
      quantity_step: item.quantityStep,
      preorder: item.preorder,
      preorder_expected_on: item.preorderExpectedOn,
    })),
    total_price: cart.totalPrice,
    currency: cart.currency,
    taxes_included: taxesIncluded,
    loyalty_points: cart.loyaltyPoints ?? 0,
    notices: cart.notices.map((notice) => ({ code: notice.code, variant_id: notice.variantId, title: notice.title, max: notice.max ?? 0 })),
  };
}
