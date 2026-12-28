// What a shopper meets on their own order's page (spec 18.15): the offer, shown once per order right after it was placed,
// and the click that takes it. A cash order takes the line itself; an order paid by card gets a linked order that goes
// to payment like any other, so nothing is charged without the shopper on the payment page.
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { isCashOnDelivery, isCollected, notStarted, nothingCollected, stillOpen } from '../../orders/index.ts';
import type { PaymentsService } from '../../payments/index.ts';
import { SHOW_WINDOW_MS, chooseOffer, versionFor, type Version } from '../domain/offer.ts';
import { priceOffer, type PricedOffer } from './price.ts';
import type { AddedLine, OfferOrder, OfferStore, OffersRepository, ShopperOffersTx } from './ports.ts';

export interface OfferCard {
  readonly headline: { readonly ar: string; readonly en: string };
  readonly title: { readonly ar: string; readonly en: string };
  readonly imageSrc: string | null;
  readonly currency: string;
  readonly fullMinor: bigint;
  readonly priceMinor: bigint;
  /** A card order's offer is a new order with its own payment; a cash order's is added to this one. */
  readonly linked: boolean;
}

export interface Visit {
  readonly subdomain: string;
  readonly token: string;
}

export type Accepted = { readonly kind: 'added' } | { readonly kind: 'redirect'; readonly url: string };

export interface ShopperOffers {
  /** The offer of this order's page, undefined when there is none; the first showing is counted. */
  card(visit: Visit): Promise<OfferCard | undefined>;
  accept(visit: Visit & { readonly ip: string; readonly returnUrl: string }): Promise<Accepted>;
}

export interface ShopperDeps {
  readonly repository: OffersRepository;
  readonly payments: Pick<PaymentsService, 'startPayment'>;
  readonly clock?: Clock | undefined;
}

const gone = (): AppError => new AppError('conflict', 'offers.not_available');

const cashOpen = (order: OfferOrder): boolean => !order.paidWithRewards && isCashOnDelivery(order.paymentMethod) && nothingCollected(order.paymentStatus) && notStarted(order.fulfilmentStatus) && stillOpen(order.status);

/** Whether an offer may be made on this order at all. */
function open(order: OfferOrder): boolean {
  if (isCashOnDelivery(order.paymentMethod)) return cashOpen(order);
  return order.paymentMethod === 'card' && isCollected(order.paymentStatus) && stillOpen(order.status);
}

function lineOf(priced: PricedOffer): AddedLine {
  const { quote } = priced;
  const [line] = quote.lines;
  if (line === undefined) throw gone();
  const tax = quote.tax?.lines[0];
  return {
    lineId: newId(),
    variantId: line.variantId,
    productId: line.productId,
    quantity: line.quantity,
    unitPriceMinor: line.unitPriceMinor,
    lineTotalMinor: line.lineTotalMinor,
    titleAr: line.titleAr,
    titleEn: line.titleEn,
    variantTitleAr: line.variantTitleAr,
    variantTitleEn: line.variantTitleEn,
    sku: line.sku,
    unitAr: line.unitAr ?? '',
    unitEn: line.unitEn ?? '',
    discountMinor: quote.discountMinor,
    discountShareMinor: tax?.discountShareMinor ?? 0n,
    taxableMinor: tax?.taxableMinor ?? 0n,
    taxMinor: tax?.taxMinor ?? 0n,
    taxExempt: tax?.exempt ?? false,
    taxAddedMinor: quote.tax?.taxAddedMinor ?? 0n,
  };
}

/** The order's offer: the one it was shown before, or the one it would be shown now. */
async function offered(tx: ShopperOffersTx, order: OfferOrder, at: Date): Promise<{ readonly offerId: string; readonly version: Version; readonly seen: boolean } | undefined> {
  const view = await tx.view(order.id);
  if (view !== undefined) {
    const offer = await tx.offer(view.offerId);
    const version = offer?.versions.find((v) => v.code === view.version);
    return offer === undefined || offer.status !== 'active' || version === undefined || view.acceptedKind !== null ? undefined : { offerId: offer.id, version, seen: true };
  }
  if (at.getTime() - order.createdAt.getTime() > SHOW_WINDOW_MS) return undefined;
  const offer = chooseOffer(await tx.liveOffers(), order, at);
  if (offer === undefined) return undefined;
  const code = versionFor(order.id, offer.splitPercent, offer.versions.length);
  const version = offer.versions.find((v) => v.code === code);
  return version === undefined ? undefined : { offerId: offer.id, version, seen: false };
}

export function createShopperOffers(deps: ShopperDeps): ShopperOffers {
  const { repository } = deps;
  const clock = deps.clock ?? systemClock;

  async function storeOf(subdomain: string): Promise<OfferStore> {
    const store = await repository.storeOf(subdomain);
    if (store === undefined) throw new AppError('not_found', 'store.not_found');
    return store;
  }

  async function card({ subdomain, token }: Visit): Promise<OfferCard | undefined> {
    const store = await storeOf(subdomain);
    const at = clock.now();
    return repository.inStore(store.id, async (tx) => {
      const order = await tx.order(token, false);
      if (order === undefined || !open(order)) return undefined;
      const found = await offered(tx, order, at);
      if (found === undefined) return undefined;
      const priced = await priceOffer(tx, order, found.offerId, found.version, at);
      const line = priced?.quote.lines[0];
      if (priced === undefined || line === undefined) return undefined;
      if (!found.seen) await tx.recordShown(order.id, found.offerId, found.version.code, at);
      const off = priced.quote.discountMinor;
      return {
        headline: { ar: found.version.headlineAr, en: found.version.headlineEn },
        title: { ar: line.titleAr, en: line.titleEn },
        imageSrc: priced.imageSrc,
        currency: order.currency,
        fullMinor: priced.quote.totalMinor + off,
        priceMinor: priced.quote.totalMinor,
        linked: !isCashOnDelivery(order.paymentMethod),
      };
    });
  }

  /** Cash on delivery: the line joins the order, all in one transaction with the order locked. */
  async function addToOrder(storeId: string, token: string): Promise<Accepted | 'card'> {
    const at = clock.now();
    return repository.inStore(storeId, async (tx) => {
      const order = await tx.order(token, true);
      const view = order === undefined ? undefined : await tx.view(order.id);
      if (order === undefined || view === undefined) throw gone();
      if (!isCashOnDelivery(order.paymentMethod)) return 'card';
      // A second click after the first: the line is there.
      if (view.acceptedKind !== null) return { kind: 'added' };
      if (!cashOpen(order)) throw gone();
      const found = await offered(tx, order, at);
      const priced = found === undefined ? undefined : await priceOffer(tx, order, found.offerId, found.version, at);
      if (priced === undefined) throw gone();
      const line = lineOf(priced);
      await tx.addLine(order, line, at);
      await tx.markAccepted(order.id, 'same_order', order.id, priced.quote.totalMinor, at);
      return { kind: 'added' };
    });
  }

  /** Card: a new order of the offered item, at the offer's price, sent to the payment page. */
  async function payLinked(storeId: string, input: Visit & { readonly ip: string; readonly returnUrl: string }): Promise<Accepted> {
    const at = clock.now();
    const prepared = await repository.inStore(storeId, async (tx) => {
      const order = await tx.order(input.token, true);
      const view = order === undefined ? undefined : await tx.view(order.id);
      if (order === undefined || view === undefined || order.paymentMethod !== 'card') throw gone();
      const offer = await tx.offer(view.offerId);
      const version = offer?.versions.find((v) => v.code === view.version);
      const variantId = version === undefined ? undefined : (version.variantId ?? (await tx.firstVariant(version.productId)));
      if (version === undefined || variantId === undefined || order.zone === undefined) throw gone();
      // A repeat of the click asks for the payment it already started, under the same key.
      if (view.acceptedKind === null && (offer?.status !== 'active' || !open(order) || (await priceOffer(tx, order, view.offerId, version, at)) === undefined)) throw gone();
      return { order, variantId, zoneId: order.zone.id, code: await tx.linkedDiscount(order, version.productId, version.percent, at), price: await priceOffer(tx, order, view.offerId, version, at) };
    });
    const { order } = prepared;
    const started = await deps.payments.startPayment({
      storeId,
      checkoutSession: order.id,
      idempotencyKey: `offer-${order.id}`,
      ip: input.ip,
      channel: 'online_store',
      language: order.language,
      customer: { name: order.name, phone: order.phone, email: order.email },
      address: order.address,
      request: { lines: [{ variantId: prepared.variantId, quantity: 1 }], zoneId: prepared.zoneId, paymentMethod: 'card', couponCode: prepared.code },
      returnUrl: input.returnUrl,
    });
    await repository.inStore(storeId, (tx) => tx.markAccepted(order.id, 'linked', started.orderId, prepared.price?.quote.totalMinor ?? 0n, at));
    return started.kind === 'redirect' ? { kind: 'redirect', url: started.url } : { kind: 'added' };
  }

  return {
    card,
    async accept(input) {
      const store = await storeOf(input.subdomain);
      const added = await addToOrder(store.id, input.token);
      return added === 'card' ? payLinked(store.id, input) : added;
    },
  };
}
