// Shared by the cart tests (spec 10.1, 11.6): a harness with the real checkout behind
// the storefront, and a shopper's browser, which is a cookie and the doors it posts to.
import type { LightMyRequestResponse } from 'fastify';
import { seedProduct, type ProductSeed } from './db-seed.ts';
import { startHarness, storeHost, type Harness, type HarnessOptions } from './storefront-kit.ts';

export function startCartHarness(options: HarnessOptions = {}): Promise<Harness> {
  return startHarness({ cart: true, pageCacheBytes: 4 * 1024 * 1024, ...options });
}

/** The number the header's cart badge shows (the base theme prints `cart.item_count` there). */
export function badgeOf(response: LightMyRequestResponse): number {
  const match = /<span class="header__count"[^>]*>(\d+)<\/span>/u.exec(response.body);
  if (match === null) throw new Error(`no cart badge in a ${response.statusCode} page`);
  return Number(match[1]);
}

/** One shopper's browser at one store: the `__Host-cart` cookie it holds, and the doors it knocks on. */
export class Shopper {
  private cookie: string | undefined;
  private readonly h: Harness;
  readonly host: string;

  constructor(h: Harness, subdomain: string, cookie?: string) {
    this.h = h;
    this.host = storeHost(subdomain);
    this.cookie = cookie;
  }

  /** The cookie header this browser sends, if it has one. */
  get cookieHeader(): string | undefined {
    return this.cookie;
  }

  get(path: string): Promise<LightMyRequestResponse> {
    return this.h.get(this.host, path, this.cookie === undefined ? {} : { cookie: this.cookie });
  }

  async add(variantId: string, quantity = 1): Promise<void> {
    const response = await this.h.app.inject({
      method: 'POST',
      url: '/cart/add',
      headers: { host: this.host, 'content-type': 'application/x-www-form-urlencoded', ...(this.cookie === undefined ? {} : { cookie: this.cookie }) },
      payload: new URLSearchParams({ form_type: 'cart_add', id: variantId, quantity: String(quantity) }).toString(),
    });
    if (response.statusCode !== 303) throw new Error(`/cart/add answered ${response.statusCode}: ${response.body}`);
    const set = response.headers['set-cookie'];
    if (typeof set === 'string') this.cookie = set.split(';')[0];
  }
}

export interface ShopWithProduct {
  readonly subdomain: string;
  readonly storeId: string;
  readonly handle: string;
  readonly productId: string;
  readonly variantId: string;
}

export async function seedShopWithProduct(h: Harness, subdomain: string, product: Partial<ProductSeed> = {}): Promise<ShopWithProduct> {
  const store = await h.seedLiveStore(subdomain);
  const handle = product.handle ?? 'oud';
  const seeded = await seedProduct(h.td, store.id, { handle, titleEn: 'Oud', titleAr: 'عود', variants: [{ price: 2500, available: 10 }], ...product });
  const variantId = seeded.variantIds[0];
  if (variantId === undefined) throw new Error('the product has no variant');
  return { subdomain, storeId: store.id, handle, productId: seeded.id, variantId };
}
