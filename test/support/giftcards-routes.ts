// The gift card module's merchant route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3, PLT-1,
// PLT-3). The doubles answer a fixed value and never touch a database: what the routes do with the real use cases is asked
// over HTTP in test/giftcards/giftcards.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { giftCardRoutes } from '../../src/modules/giftcards/http/routes.ts';
import type { GiftCardService } from '../../src/modules/giftcards/application/service.ts';
import type { CardDetail } from '../../src/modules/giftcards/domain/types.ts';

const WHEN = new Date('2030-01-01T00:00:00.000Z');
const ID = '99999999-9999-4999-8999-999999999999';

const CARD: CardDetail = { id: ID, last4: '0000', initialMinor: '100', balanceMinor: '100', currency: 'SAR', status: 'active', expiresAt: null, note: '', customerId: null, customerName: '', orderId: null, createdAt: WHEN, entries: [] };

const GIFT_CARDS_DOUBLE: GiftCardService = {
  issue: () => Promise.resolve({ card: CARD, code: 'double' }),
  list: () => Promise.resolve([CARD]),
  get: () => Promise.resolve(CARD),
  disable: () => Promise.resolve(CARD),
  products: () => Promise.resolve([]),
  markProduct: () => Promise.resolve(),
  unmarkProduct: () => Promise.resolve(),
  ofOrder: () => Promise.resolve({ paid: [], bought: [] }),
  issueForOrder: () => Promise.resolve(0),
  shopperView: () => Promise.resolve({ cards: [], paidMinor: '0' }),
  sendDueMails: () => Promise.resolve(0),
};

export const GIFTCARDS_ROUTE_PLUGINS: readonly RoutePlugin[] = [giftCardRoutes({ giftCards: GIFT_CARDS_DOUBLE })];
