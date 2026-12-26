// The checkout module's use cases, wired to one repository, one store directory
// and one clock. The panel's routes, the storefront's cart door and the worker
// call these; orders call the `CheckoutHold` (hold.ts) on their own transaction.
import type { Actor } from '../../../kernel/actor.ts';
import type { CouponInput, ZoneInput } from '../domain/merchant-input.ts';
import { addToCart, changeCart, readCart, updateCart, type AddInput, type CartRequest, type CartResult, type ChangeInput, type UpdateInput } from './cart.ts';
import { contextOf, type CheckoutDeps } from './context.ts';
import {
  createCoupon,
  createZone,
  deleteCoupon,
  deleteZone,
  getCheckoutSettings,
  getCoupon,
  getZone,
  listCoupons,
  listZones,
  saveCheckoutSettings,
  updateCoupon,
  updateZone,
  zoneViewOf,
  type CheckoutSettingsView,
  type CouponView,
  type Page,
  type PageInput,
  type SettingsInput,
  type ZoneView,
} from './merchant.ts';
import { getPaymentMethods, savePaymentMethods, type PaymentMethodsInput, type PaymentMethodsView } from './payment-methods.ts';
import { AppError } from '../../../kernel/errors.ts';
import { detectAbandonedCarts, listAbandonedCarts, recoverCart, saveCartContact, type AbandonedList, type ContactInput, type Detected, type RecoverInput } from './abandoned.ts';
import { sweepIdleCarts, type Swept } from './sweeper.ts';
import { createShippingSetup, type ShippingSetup } from './shipping-setup.ts';

/** What the merchant's routes use. Every use case takes the actor first (spec 15.1). */
export interface MerchantCheckout {
  listCoupons(actor: Actor | undefined, input: PageInput): Promise<Page<CouponView>>;
  getCoupon(actor: Actor | undefined, id: string): Promise<CouponView>;
  createCoupon(actor: Actor | undefined, input: CouponInput): Promise<CouponView>;
  updateCoupon(actor: Actor | undefined, id: string, input: CouponInput): Promise<CouponView>;
  deleteCoupon(actor: Actor | undefined, id: string): Promise<void>;
  listZones(actor: Actor | undefined, input: PageInput): Promise<Page<ZoneView>>;
  getZone(actor: Actor | undefined, id: string): Promise<ZoneView>;
  createZone(actor: Actor | undefined, input: ZoneInput): Promise<ZoneView>;
  updateZone(actor: Actor | undefined, id: string, input: ZoneInput): Promise<ZoneView>;
  deleteZone(actor: Actor | undefined, id: string): Promise<void>;
  getCheckoutSettings(actor: Actor | undefined): Promise<CheckoutSettingsView>;
  saveCheckoutSettings(actor: Actor | undefined, input: SettingsInput): Promise<CheckoutSettingsView>;
  listPaymentMethods(actor: Actor | undefined): Promise<PaymentMethodsView>;
  savePaymentMethods(actor: Actor | undefined, input: PaymentMethodsInput): Promise<PaymentMethodsView>;
  /** The carts left behind with a contact, newest first, and how many of them came back (spec 18.6). */
  listAbandonedCarts(actor: Actor | undefined, input: PageInput): Promise<AbandonedList>;
}

/** The storefront's door: a visitor of one store, no actor. */
export interface StorefrontCheckout {
  addToCart(input: AddInput): Promise<CartResult>;
  changeCart(input: ChangeInput): Promise<CartResult>;
  updateCart(input: UpdateInput): Promise<CartResult>;
  readCart(request: CartRequest): Promise<CartResult>;
  /** The phone or e-mail a shopper leaves at the cart door. */
  saveCartContact(input: ContactInput): Promise<void>;
  /** Brings the lines of an abandoned cart (by its link) into the visitor's cart. */
  recoverCart(input: RecoverInput): Promise<CartResult>;
  /** The zones a shopper may choose from at checkout: the store's active ones. */
  activeZones(subdomain: string): Promise<readonly ZoneView[]>;
}

export interface CheckoutService extends MerchantCheckout, StorefrontCheckout {
  /** The merchant's methods, areas, pickup locations and slots (spec 18.7). */
  readonly shipping: ShippingSetup;
  /** Deletes carts idle for 30 days. Unscheduled: the worker will call it. */
  sweepIdleCarts(): Promise<Swept>;
  /** Marks the carts with a contact that nobody finished as abandoned, a small batch per store in turn (a background job). */
  detectAbandonedCarts(options?: { readonly batch?: number; readonly budgetMs?: number; readonly olderThanMs?: number }): Promise<Detected>;
}

export function createCheckoutService(deps: CheckoutDeps): CheckoutService {
  const ctx = contextOf(deps);
  return {
    shipping: createShippingSetup(ctx),
    listCoupons: (actor, input) => listCoupons(ctx, actor, input),
    getCoupon: (actor, id) => getCoupon(ctx, actor, id),
    createCoupon: (actor, input) => createCoupon(ctx, actor, input),
    updateCoupon: (actor, id, input) => updateCoupon(ctx, actor, id, input),
    deleteCoupon: (actor, id) => deleteCoupon(ctx, actor, id),
    listZones: (actor, input) => listZones(ctx, actor, input),
    getZone: (actor, id) => getZone(ctx, actor, id),
    createZone: (actor, input) => createZone(ctx, actor, input),
    updateZone: (actor, id, input) => updateZone(ctx, actor, id, input),
    deleteZone: (actor, id) => deleteZone(ctx, actor, id),
    getCheckoutSettings: (actor) => getCheckoutSettings(ctx, actor),
    saveCheckoutSettings: (actor, input) => saveCheckoutSettings(ctx, actor, input),
    listPaymentMethods: (actor) => getPaymentMethods(ctx, actor),
    savePaymentMethods: (actor, input) => savePaymentMethods(ctx, actor, input),
    addToCart: (input) => addToCart(ctx, input),
    changeCart: (input) => changeCart(ctx, input),
    updateCart: (input) => updateCart(ctx, input),
    readCart: (request) => readCart(ctx, request),
    saveCartContact: (input) => saveCartContact(ctx, input),
    recoverCart: (input) => recoverCart(ctx, input),
    listAbandonedCarts: (actor, input) => listAbandonedCarts(ctx, actor, input),
    detectAbandonedCarts: (options) => detectAbandonedCarts(ctx, options),
    async activeZones(subdomain) {
      const store = await ctx.stores.resolve(subdomain);
      if (store === undefined || (store.status !== 'active' && store.status !== 'pending_review')) throw new AppError('not_found', 'store.not_found');
      return ctx.repository.inStore(store.id, async (tx) => (await tx.activeZones()).map(zoneViewOf));
    },
    sweepIdleCarts: () => sweepIdleCarts(ctx),
  };
}

