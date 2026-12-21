// The `cart` a template reads (docs/spec/theme-liquid.md): the shopper's cart as the
// request carried it, plain data, no loading. Money is an integer in minor units, like
// every other price a template sees. A request with no cart is an empty cart.
import type { CartSnapshot } from '../../domain/render-types.ts';
import type { Obj } from './theme-files.ts';

export function cartObject(cart: CartSnapshot | undefined, shopCurrency: string): Obj {
  if (cart === undefined) return { item_count: 0, items: [], total_price: 0, currency: shopCurrency, notices: [] };
  return {
    item_count: cart.itemCount,
    items: cart.items.map((item) => ({
      id: item.variantId,
      key: item.variantId,
      variant_id: item.variantId,
      product_handle: item.productHandle,
      title: item.title,
      variant_title: item.variantTitle,
      url: `/products/${encodeURIComponent(item.productHandle)}`,
      image: item.imageSrc === undefined ? undefined : { src: item.imageSrc, alt: item.title, width: undefined, height: undefined },
      price: item.price,
      line_price: item.linePrice,
      quantity: item.quantity,
    })),
    total_price: cart.totalPrice,
    currency: cart.currency,
    notices: cart.notices.map((notice) => ({ code: notice.code, variant_id: notice.variantId, title: notice.title, max: notice.max ?? 0 })),
  };
}
