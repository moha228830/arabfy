// Gift cards (spec 18.14): the merchant issues and disables them; a shopper's paid order makes them; the buyer reads the
// code on the order page and in a mail. The balance moves only through the database (issue here; spending and giving back
// on the order's own transaction). A code never goes into a log, an audit row or an event.
import { randomBytes } from 'node:crypto';
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { codeHash, grouped, newCode } from '../domain/code.ts';
import type { CardDetail, CardView, GiftProduct, OrderGiftCards } from '../domain/types.ts';
import type { CodeVault, GiftCardMail, GiftCardRepository, GiftCardTx, Who } from './ports.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MINOR = /^[1-9]\d{0,11}$/u;
const MAIL_ATTEMPTS = 5;

export interface IssueInput {
  readonly valueMinor: string;
  readonly expiresOn?: string | undefined;
  readonly note?: string | undefined;
  readonly customerId?: string | undefined;
}

export interface GiftCardDeps {
  readonly repository: GiftCardRepository;
  /** Absent: the platform has no keys, and a card a shopper buys cannot be shown again. */
  readonly vault?: CodeVault | undefined;
  readonly mail?: GiftCardMail | undefined;
  readonly clock?: Clock | undefined;
  readonly random?: ((size: number) => Uint8Array) | undefined;
}

export interface ShopperCard {
  readonly code: string;
  readonly valueMinor: string;
  readonly currency: string;
}

export interface GiftCardService {
  issue(actor: Actor | undefined, input: IssueInput): Promise<{ readonly card: CardDetail; readonly code: string }>;
  list(actor: Actor | undefined): Promise<readonly CardView[]>;
  get(actor: Actor | undefined, id: string): Promise<CardDetail>;
  disable(actor: Actor | undefined, id: string): Promise<CardDetail>;
  products(actor: Actor | undefined): Promise<readonly GiftProduct[]>;
  markProduct(actor: Actor | undefined, productId: string): Promise<void>;
  unmarkProduct(actor: Actor | undefined, productId: string): Promise<void>;
  ofOrder(actor: Actor | undefined, orderId: string): Promise<OrderGiftCards>;
  /** Makes the cards a paid order bought: once each, however often it is asked. */
  issueForOrder(storeId: string, orderId: string): Promise<number>;
  /** The buyer's codes, for the page of their order (found by the order's tracking token). */
  shopperView(subdomain: string, token: string): Promise<{ readonly cards: readonly ShopperCard[]; readonly paidMinor: string }>;
  sendDueMails(): Promise<number>;
}

const notFound = (): AppError => new AppError('not_found', 'giftcards.not_found');

const known = (id: string): string => {
  if (!UUID.test(id)) throw notFound();
  return id.toLowerCase();
};

const found = async (tx: GiftCardTx, id: string): Promise<CardDetail> => {
  const card = await tx.card(id);
  if (card === undefined) throw notFound();
  return card;
};

function expiryOf(on: string | undefined, at: Date): Date | null {
  if (on === undefined || on === '') return null;
  const end = new Date(`${on}T23:59:59Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(on) || Number.isNaN(end.getTime()) || end <= at) throw new AppError('invalid', 'giftcards.expiry_invalid');
  return end;
}

export function createGiftCardService(deps: GiftCardDeps): GiftCardService {
  const clock = deps.clock ?? systemClock;
  const random = deps.random ?? randomBytes;

  // Async, so a refused scope is a rejected promise like every other refusal.
  async function inStore<T>(actor: Actor | undefined, scope: Scope, fn: (tx: GiftCardTx, who: Who, storeId: string, at: Date) => Promise<T>): Promise<T> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    return deps.repository.inStore(checked.storeId, (tx) => fn(tx, { kind: checked.kind, id: checked.id }, checked.storeId, clock.now()));
  }


  return {
    async issue(actor, input) {
      if (!MINOR.test(input.valueMinor)) throw new AppError('invalid', 'giftcards.value_invalid');
      const note = (input.note ?? '').trim();
      if (note.length > 500) throw new AppError('invalid', 'giftcards.note_too_long');
      return inStore(actor, 'write_marketing', async (tx, who, storeId, at) => {
        const customerId = input.customerId === undefined || input.customerId === '' ? null : input.customerId;
        if (customerId !== null && (!UUID.test(customerId) || !(await tx.customerExists(customerId)))) throw new AppError('invalid', 'giftcards.customer_unknown');
        const code = newCode(random);
        const id = newId();
        await tx.insertCard(
          { id, codeHash: codeHash(storeId, code), last4: code.slice(-4), codeSealed: null, initialMinor: BigInt(input.valueMinor), currency: await tx.currency(), expiresAt: expiryOf(input.expiresOn, at), note, customerId, orderId: null, orderLineId: null, unitIndex: null, mailDue: false, at },
          who,
        );
        await tx.audit('giftcard.issued', id, who, at);
        return { card: await found(tx, id), code: grouped(code) };
      });
    },
    list: (actor) => inStore(actor, 'read_marketing', (tx) => tx.cards(500)),
    get: (actor, id) => inStore(actor, 'read_marketing', (tx) => found(tx, known(id))),
    disable: (actor, id) =>
      inStore(actor, 'write_marketing', async (tx, who, _storeId, at) => {
        const cardId = known(id);
        await found(tx, cardId);
        if (await tx.disable(cardId, who, at)) await tx.audit('giftcard.disabled', cardId, who, at);
        return found(tx, cardId);
      }),
    products: (actor) => inStore(actor, 'read_marketing', (tx) => tx.products()),
    markProduct: (actor, productId) =>
      inStore(actor, 'write_marketing', async (tx, _who, _storeId, at) => {
        if (!(await tx.markProduct(known(productId), at))) throw new AppError('not_found', 'giftcards.product_not_found');
      }),
    unmarkProduct: (actor, productId) =>
      inStore(actor, 'write_marketing', async (tx) => {
        if (!(await tx.unmarkProduct(known(productId)))) throw new AppError('not_found', 'giftcards.product_not_found');
      }),
    ofOrder: (actor, orderId) => inStore(actor, 'read_marketing', (tx) => tx.orderCards(known(orderId))),

    issueForOrder(storeId, orderId) {
      return deps.repository.inStore(storeId, async (tx) => {
        const units = await tx.boughtUnits(orderId);
        if (units.length === 0) return 0;
        const at = clock.now();
        const who: Who = { kind: 'system', id: 'giftcards' };
        let made = 0;
        for (const unit of units) {
          const code = newCode(random);
          const id = newId();
          // With no keys the code could never be shown again: the order's cards are not made until there are keys.
          if (deps.vault === undefined) throw new AppError('unavailable', 'giftcards.sales_unavailable');
          const fresh = await tx.insertCard(
            { id, codeHash: codeHash(storeId, code), last4: code.slice(-4), codeSealed: deps.vault.seal(storeId, id, code), initialMinor: unit.valueMinor, currency: unit.currency, expiresAt: null, note: '', customerId: unit.customerId, orderId, orderLineId: unit.lineId, unitIndex: unit.unitIndex, mailDue: unit.email !== '', at },
            who,
          );
          if (fresh) made += 1;
        }
        return made;
      });
    },

    async shopperView(subdomain, token) {
      const order = await deps.repository.orderOfToken(subdomain, token);
      if (order === undefined) return { cards: [], paidMinor: '0' };
      const vault = deps.vault;
      return deps.repository.inStore(order.storeId, async (tx) => ({
        cards: vault === undefined ? [] : (await tx.sealedOfOrder(order.orderId)).map((c) => ({ code: grouped(vault.open(order.storeId, c.id, c.sealed)), valueMinor: c.initialMinor.toString(), currency: c.currency })),
        paidMinor: (await tx.paidByCards(order.orderId)).toString(),
      }));
    },

    async sendDueMails() {
      const vault = deps.vault;
      const mail = deps.mail;
      if (vault === undefined || mail === undefined) return 0;
      let sent = 0;
      for (const storeId of await deps.repository.storesWithDueMail()) {
        const due = await deps.repository.inStore(storeId, (tx) => tx.dueMails(50));
        for (const card of due) {
          // The mail leaves outside any transaction; a failure is tried again, a few times.
          let delivered = true;
          try {
            await mail.send({ to: card.to, locale: card.locale, key: `giftcard:${card.id}`, ...cardMail(card.locale, card.storeName, card.orderNumber, grouped(vault.open(storeId, card.id, card.sealed)), card.initialMinor, card.currency) });
          } catch {
            delivered = false;
          }
          await deps.repository.inStore(storeId, (tx) => tx.markMail(card.id, delivered));
          if (delivered) sent += 1;
        }
      }
      return sent;
    },
  };
}

export const CARD_MAIL_ATTEMPTS = MAIL_ATTEMPTS;

function cardMail(locale: 'ar' | 'en', storeName: string, orderNumber: number, code: string, minor: bigint, currency: string): { subject: string; text: string } {
  const value = isCurrencyCode(currency) ? `${formatMoney(money(minor, currency))} ${currency}` : `${minor.toString()} ${currency}`;
  return locale === 'ar'
    ? { subject: `بطاقة هديتك من ${storeName}`, text: `طلبك رقم ${orderNumber}: بطاقة هدية بقيمة ${value}.\nالرمز: ${code}\nاكتبه في صفحة إتمام الطلب. من يملك الرمز يستطيع استعماله فاحفظه.` }
    : { subject: `Your gift card from ${storeName}`, text: `Order ${orderNumber}: a gift card worth ${value}.\nCode: ${code}\nType it on the checkout page. Anyone who has the code can use it, so keep it safe.` };
}
