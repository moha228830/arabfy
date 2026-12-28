// Milestone 27 part A put together (spec 18.14): gift cards, the loyalty programme and affiliates, what they do at the
// checkout and on the storefront, and the work they do on their own.
import type { FastifyInstance } from 'fastify';
import type { Clock } from '../kernel/clock.ts';
import type { Database, Tx } from '../kernel/db/index.ts';
import type { ConsumerContext, EventConsumer } from '../kernel/events/index.ts';
import type { SharedCounter } from '../kernel/fair-use.ts';
import type { Dictionary, Language } from '../kernel/http/messages.ts';
import { mergeMessages } from '../kernel/http/merge-messages.ts';
import type { RoutePlugin } from '../kernel/http/routes.ts';
import type { UrlConfig } from '../kernel/http/urls.ts';
import { openSecret, sealSecret } from '../kernel/secrets/envelope.ts';
import type { Keyring } from '../kernel/secrets/keyring.ts';
import { createAffiliateService, type AffiliateService } from '../modules/affiliates/index.ts';
import { AFFILIATE_MESSAGES } from '../modules/affiliates/http/messages.ts';
import { affiliatePageRoutes } from '../modules/affiliates/http/public-page.ts';
import { affiliateRoutes } from '../modules/affiliates/http/routes.ts';
import { installAffiliateLinks } from '../modules/affiliates/http/storefront-hook.ts';
import { createPostgresAffiliates } from '../modules/affiliates/infra/postgres-affiliates.ts';
import type { CodeAttempts, Tenders } from '../modules/checkout/index.ts';
import { createGiftCardService, type CodeVault, type GiftCardMail, type GiftCardService } from '../modules/giftcards/index.ts';
import { GIFTCARD_MESSAGES } from '../modules/giftcards/http/messages.ts';
import { giftCardOrderExtras } from '../modules/giftcards/http/order-extras.ts';
import { giftCardRoutes } from '../modules/giftcards/http/routes.ts';
import { createPostgresGiftCards } from '../modules/giftcards/infra/postgres-giftcards.ts';
import { giftCardTenders } from '../modules/giftcards/infra/tenders.ts';
import { createLoyaltyService, type LoyaltyService } from '../modules/loyalty/index.ts';
import { LOYALTY_MESSAGES } from '../modules/loyalty/http/messages.ts';
import { loyaltyRoutes } from '../modules/loyalty/http/routes.ts';
import { createPostgresLoyalty } from '../modules/loyalty/infra/postgres-loyalty.ts';
import { loyaltyTenders } from '../modules/loyalty/infra/tenders.ts';
import type { CartPoints } from '../storefront-cart.ts';
import { logLine } from './log.ts';

/** Gift cards and points on the transaction of an order or of a checkout page. */
export const checkoutTenders = (tx: Tx, storeId: string): Tenders => ({ ...giftCardTenders(tx, storeId), ...loyaltyTenders(tx, storeId) });

/** Wrong gift card codes in a quarter of an hour, from one cart and from one address. */
export const CODE_FAILURES_PER_CART = 5;
export const CODE_FAILURES_PER_IP = 20;
const CODE_WINDOW_MS = 15 * 60_000;

const keys = (who: { readonly cart: string; readonly ip: string }): readonly (readonly [string, number])[] => [
  [`giftcard:cart:${who.cart}`, CODE_FAILURES_PER_CART],
  [`giftcard:ip:${who.ip}`, CODE_FAILURES_PER_IP],
];

export function codeAttempts(counter: SharedCounter): CodeAttempts {
  return {
    blocked: (who) => keys(who).some(([key, limit]) => counter.used(key, CODE_WINDOW_MS) >= limit),
    failed: (who) => {
      for (const [key, limit] of keys(who)) counter.hit(key, limit, CODE_WINDOW_MS);
    },
  };
}

const owner = (storeId: string, cardId: string): { scope: string; name: string } => ({ scope: storeId, name: `giftcard:${cardId}` });

function vaultOf(keyring: Keyring): CodeVault {
  return { seal: (storeId, cardId, code) => sealSecret(keyring, owner(storeId, cardId), code), open: (storeId, cardId, sealed) => openSecret(keyring, owner(storeId, cardId), sealed) };
}

const orderOfEvent = (context: ConsumerContext): string | undefined => {
  const { event } = context;
  if (event.entityType === 'order') return event.entityId;
  const id = event.payload['orderId'];
  return typeof id === 'string' ? id : undefined;
};

export interface M27aComposition {
  readonly giftCards: GiftCardService;
  readonly loyalty: LoyaltyService;
  readonly affiliates: AffiliateService;
  readonly plugins: readonly RoutePlugin[];
  readonly messages: Readonly<Record<Language, Dictionary>>;
  readonly consumers: readonly EventConsumer[];
  /** The work done on timers: the mails of bought cards, and the points whose time came. */
  readonly sendCardMails: () => Promise<number>;
  readonly runLoyalty: () => Promise<unknown>;
  /** What the storefront installs: the affiliate link and the affiliate's page. */
  readonly storefront: (app: FastifyInstance, stores: Parameters<typeof installAffiliateLinks>[1]['stores']) => void;
  readonly orderExtras: ReturnType<typeof giftCardOrderExtras>;
  readonly cartPoints: CartPoints;
}

export interface M27aInput {
  readonly db: Database;
  readonly clock: Clock;
  readonly urls: UrlConfig;
  readonly keyring: Keyring | undefined;
  readonly mail: GiftCardMail;
  /** Whether stores may switch loyalty on (only once shoppers sign in, m28). Absent: they may not. */
  readonly loyaltyOpen?: boolean | undefined;
}

export function composeM27a(input: M27aInput): M27aComposition {
  const { db, clock, urls, keyring } = input;
  const giftCards = createGiftCardService({ repository: createPostgresGiftCards(db), vault: keyring === undefined ? undefined : vaultOf(keyring), mail: input.mail, clock });
  const loyalty = createLoyaltyService({ repository: createPostgresLoyalty(db), clock, open: input.loyaltyOpen });
  const affiliates = createAffiliateService({ repository: createPostgresAffiliates(db), clock });
  return {
    giftCards,
    loyalty,
    affiliates,
    plugins: [giftCardRoutes({ giftCards }), loyaltyRoutes({ loyalty }), affiliateRoutes({ affiliates, urls })],
    messages: mergeMessages(GIFTCARD_MESSAGES, LOYALTY_MESSAGES, AFFILIATE_MESSAGES),
    consumers: [
      {
        name: 'gift_cards',
        types: ['payment.captured'],
        delivery: 'every',
        async handle(context) {
          const order = orderOfEvent(context);
          if (order !== undefined) await giftCards.issueForOrder(context.event.storeId, order);
        },
      },
      {
        name: 'loyalty',
        types: ['order.created', 'order.confirmed', 'order.status_changed', 'payment.captured', 'payment.corrected', 'refund.recorded', 'return.completed'],
        delivery: 'every',
        async handle(context) {
          const order = orderOfEvent(context);
          if (order !== undefined) await loyalty.reconcile(context.event.storeId, order);
        },
      },
    ],
    sendCardMails: () => giftCards.sendDueMails(),
    runLoyalty: () => loyalty.runDue(),
    storefront(app, stores) {
      installAffiliateLinks(app, { affiliates, stores, urls, warn: (event, fields) => logLine(event, fields) });
      void app.register(affiliatePageRoutes({ affiliates, host: new RegExp(`^checkout\\.${urls.storesDomain.replaceAll('.', '\\.')}(:\\d+)?$`, 'iu') }));
    },
    orderExtras: giftCardOrderExtras(giftCards),
    async cartPoints({ subdomain, amountMinor, currency }) {
      const store = await db.resolveStore(subdomain);
      return store === undefined ? 0 : loyalty.earnedFor(store.id, amountMinor, currency);
    },
  };
}
