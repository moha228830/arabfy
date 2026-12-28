// Cash-on-delivery confirmation (spec 18.16). A new order waiting for the merchant that matches the store's setting is asked
// about by WhatsApp; what the shopper answers is recorded, and the base then confirms or rejects the order with the actions it
// already has, or only marks it. A reply never moves an order the merchant has moved: the action refuses any other state.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import type { EventConsumer } from '../../../kernel/events/index.ts';
import { awaitsConfirmation, COD_METHOD } from '../../orders/index.ts';
import {
  CONFIRM_REASON,
  CONFIRMATION_MODES,
  CONFIRMATION_STATES,
  DECLINE_REASON,
  isAnswered,
  MAX_RESENDS,
  RESEND_GAP_MS,
  type ConfirmationOutcome,
  type ConfirmationSettings,
  type ConfirmationState,
} from '../domain/confirmation.ts';
import type { ConfirmationItem, ConfirmationPorts, ConfirmationRow, ConfirmationsRepository } from './ports.ts';

const HOLD_MS = 5 * 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const MAX_PAGE = 100;

export { CONFIRMATION_MODES, CONFIRMATION_STATES };

export interface ConfirmationsDeps<Scope> {
  readonly repository: ConfirmationsRepository<Scope>;
  readonly ports: ConfirmationPorts<Scope>;
  readonly clock?: Clock;
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export interface ListInput {
  readonly state?: ConfirmationState | undefined;
  readonly orderIds?: readonly string[] | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface ConfirmationPage {
  readonly items: readonly ConfirmationItem[];
  readonly nextCursor: string | null;
}

const encode = (at: Date, orderId: string): string => Buffer.from(`${at.toISOString()}|${orderId}`, 'utf8').toString('base64url');

function decode(cursor: string): { readonly at: Date; readonly orderId: string } {
  const [iso = '', orderId = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || !UUID.test(orderId)) throw new AppError('invalid', 'confirmations.cursor_invalid');
  return { at, orderId };
}

const knownId = (orderId: string): string => {
  if (!UUID.test(orderId)) throw new AppError('not_found', 'confirmations.not_found');
  return orderId;
};

/** A provider's message statuses that say the message is on the phone. */
const REACHED: { has(status: 'sent' | 'delivered' | 'read' | 'failed'): boolean } = { has: (status) => status !== 'sent' && status !== 'failed' };

const reading = (actor: Actor | undefined): Actor => requireScope(actor, actor?.storeId ?? '', 'read_marketing');
const writing = (actor: Actor | undefined): Actor => requireScope(actor, actor?.storeId ?? '', 'write_marketing');

export function createConfirmationsService<Scope>(deps: ConfirmationsDeps<Scope>) {
  const { repository, ports } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.log ?? (() => undefined);

  /** A new order: whether it is asked about is decided by the worker (the risk score needs its own reads). */
  const consumer: EventConsumer = {
    name: 'cod-confirmation',
    types: ['order.created'],
    delivery: 'every',
    async handle({ event }) {
      // The store of the delivery: the repository joins this transaction.
      await repository.inStore(event.storeId, async (store) => {
        if (!(await store.channelOn())) return;
        const settings = await store.settings();
        if (settings.mode === 'off') return;
        const order = await store.order(event.entityId);
        if (order === undefined || order.paymentMethod !== COD_METHOD || !awaitsConfirmation(order.status)) return;
        await store.add(event.entityId, clock.now());
      });
    },
  };

  async function decide(storeId: string, orderId: string): Promise<void> {
    const at = clock.now();
    const claimed = await repository.inStore(storeId, (store) => store.claim(orderId, at, new Date(at.getTime() + HOLD_MS)));
    if (claimed === undefined) return;
    const settings = await repository.inStore(storeId, (store) => store.settings());
    const score = settings.mode === 'risk' ? await ports.riskScore(storeId, orderId) : undefined;
    await repository.inStore(storeId, async (store) => {
      const row = await store.lock(orderId);
      if (row === undefined || row.state !== 'queued') return;
      const order = await store.order(orderId);
      const wanted = order !== undefined && awaitsConfirmation(order.status) && settings.mode !== 'off' && (settings.mode === 'all' || (score ?? 0) >= settings.riskThreshold);
      // A resend was asked for by the merchant, so it goes whatever the setting says now.
      if (order === undefined || !awaitsConfirmation(order.status) || (!wanted && row.requests === 0)) {
        await store.remove(orderId);
        return;
      }
      // The key of a message is its order and the moment it was asked, so a resend after a failed one is a new message.
      await ports.request(store.scope, { orderId, locale: order.language, attempt: clock.now().getTime() });
      await store.handedOver(orderId, clock.now());
    });
  }

  return {
    consumer,

    async getSettings(actor: Actor | undefined): Promise<ConfirmationSettings> {
      const who = reading(actor);
      return repository.inStore(who.storeId, (store) => store.settings());
    },

    async saveSettings(actor: Actor | undefined, input: ConfirmationSettings): Promise<ConfirmationSettings> {
      const who = writing(actor);
      if (!Number.isInteger(input.riskThreshold) || input.riskThreshold < 1 || input.riskThreshold > 100 || !Number.isInteger(input.noReplyHours) || input.noReplyHours < 1 || input.noReplyHours > 168) {
        throw new AppError('invalid', 'confirmations.settings_invalid');
      }
      await repository.inStore(who.storeId, (store) => store.saveSettings(input, clock.now()));
      return input;
    },

    async list(actor: Actor | undefined, input: ListInput): Promise<ConfirmationPage> {
      const who = reading(actor);
      const limit = input.limit ?? 30;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE || (input.orderIds?.length ?? 0) > MAX_PAGE || (input.state !== undefined && !CONFIRMATION_STATES.includes(input.state))) {
        throw new AppError('invalid', 'confirmations.page_invalid');
      }
      const before = input.cursor === undefined ? undefined : decode(input.cursor);
      const rows = await repository.inStore(who.storeId, (store) =>
        store.list({ limit: limit + 1, ...(input.state === undefined ? {} : { state: input.state }), ...(input.orderIds === undefined ? {} : { orderIds: input.orderIds.filter((id) => UUID.test(id)) }), ...(before === undefined ? {} : { before }) }),
      );
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return { items, nextCursor: rows.length > limit && last !== undefined ? encode(last.createdAt, last.orderId) : null };
    },

    async get(actor: Actor | undefined, orderId: string): Promise<{ readonly confirmation: ConfirmationRow | null; readonly canResend: boolean }> {
      const who = reading(actor);
      return repository.inStore(who.storeId, async (store) => {
        const order = await store.order(knownId(orderId));
        if (order === undefined) throw new AppError('not_found', 'confirmations.not_found');
        const row = await store.get(orderId);
        const canResend = (await store.channelOn()) && awaitsConfirmation(order.status) && order.paymentMethod === COD_METHOD && (row === undefined || (!isAnswered(row.state) && row.requests <= MAX_RESENDS));
        return { confirmation: row ?? null, canResend };
      });
    },

    async resend(actor: Actor | undefined, orderId: string): Promise<{ readonly confirmation: ConfirmationRow }> {
      const who = writing(actor);
      return repository.inStore(who.storeId, async (store) => {
        const order = await store.order(knownId(orderId));
        if (order === undefined) throw new AppError('not_found', 'confirmations.not_found');
        if (!(await store.channelOn())) throw new AppError('conflict', 'confirmations.channel_off');
        if (order.paymentMethod !== COD_METHOD || !awaitsConfirmation(order.status)) throw new AppError('conflict', 'confirmations.order_moved');
        const at = clock.now();
        const row = await store.lock(orderId);
        if (row !== undefined && isAnswered(row.state)) throw new AppError('conflict', 'confirmations.answered');
        const last = await store.lastRequestAt(orderId);
        if (last !== undefined && at.getTime() - last.getTime() < RESEND_GAP_MS) throw new AppError('limit', 'confirmations.resend_too_soon');
        const requests = row?.requests ?? 0;
        if (requests > MAX_RESENDS) throw new AppError('limit', 'confirmations.resend_limit');
        if (row === undefined) await store.add(orderId, at);
        await store.reopen(orderId, at, Math.max(requests, 1));
        const after = await store.get(orderId);
        if (after === undefined) throw new AppError('internal', 'confirmations.not_found');
        return { confirmation: after };
      });
    },

    /** The message queue's word about a confirmation message, in the transaction that records it. */
    async messageEnded(storeId: string, outcome: { readonly orderId: string; readonly result: 'sent' | 'dead' | 'skipped' }): Promise<void> {
      await repository.inStore(storeId, async (store) => {
        const row = await store.lock(outcome.orderId);
        if (row === undefined || isAnswered(row.state)) return;
        if (outcome.result === 'sent') await store.setState(outcome.orderId, { state: 'requested', at: clock.now(), requests: row.requests + 1 });
        else await store.setState(outcome.orderId, { state: 'failed', at: clock.now() });
      });
    },

    /** The provider's word about a message: the confirmation reached the phone. */
    async messageStatus(storeId: string, messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed'): Promise<void> {
      await repository.inStore(storeId, async (store) => {
        await ports.delivery(store.scope, messageId, status);
        const message = await ports.messageOf(store.scope, messageId);
        if (message?.kind !== 'cod_confirm') return;
        const row = await store.lock(message.orderId);
        if (row === undefined) return;
        if (REACHED.has(status) && row.state === 'requested') await store.setState(message.orderId, { state: 'delivered', at: clock.now() });
        else if (status === 'failed' && row.state === 'requested') await store.setState(message.orderId, { state: 'failed', at: clock.now() });
      });
    },

    /**
     * The shopper's answer. The message it replies to must be one this store sent as a confirmation: that ties the answer to
     * the order and the store. The answer is recorded once; then the base acts if the store said so.
     */
    async reply(storeId: string, messageId: string, answer: 'confirmed' | 'declined'): Promise<void> {
      const found = await repository.inStore(storeId, async (store) => {
        const message = await ports.messageOf(store.scope, messageId);
        if (message === undefined || message.kind !== 'cod_confirm') return undefined;
        const row = await store.get(message.orderId);
        // An answer already acted on is not acted on again; one recorded and not yet acted on (a crash) is finished.
        if (row === undefined || (isAnswered(row.state) && (row.outcome !== null || row.state !== answer))) return undefined;
        const settings = await store.settings();
        if (!isAnswered(row.state)) await store.setState(message.orderId, { state: answer, at: clock.now() });
        const order = await store.order(message.orderId);
        return { orderId: message.orderId, auto: answer === 'confirmed' ? settings.autoConfirm : settings.autoCancel, waiting: order !== undefined && awaitsConfirmation(order.status), actorId: (await store.installId()) ?? 'whatsapp' };
      });
      if (found === undefined) return;
      let outcome: ConfirmationOutcome = found.waiting ? 'marked' : 'order_moved';
      if (found.waiting && found.auto) {
        const action = answer === 'confirmed' ? 'confirm' : 'reject';
        const result = await ports.act(storeId, found.orderId, action, found.actorId, answer === 'confirmed' ? CONFIRM_REASON : DECLINE_REASON);
        outcome = result === 'moved' ? 'order_moved' : answer === 'confirmed' ? 'confirmed_order' : 'rejected_order';
      }
      await repository.inStore(storeId, (store) => store.setOutcome(found.orderId, outcome));
    },

    /** One pass of the worker: decide about new orders, and mark the unanswered ones. */
    async runDue(limit = 20): Promise<{ readonly decided: number; readonly expired: number }> {
      let decided = 0;
      let expired = 0;
      for (const storeId of (await repository.storesWithWork(clock.now())).slice(0, 200)) {
        for (const orderId of await repository.queued(storeId, clock.now(), limit)) {
          try {
            await decide(storeId, orderId);
            decided += 1;
          } catch (error) {
            // The row comes back after its hold; one order's failure does not stop the others.
            log('confirmations.decide_failed', { store: storeId, error: error instanceof Error ? error.name : 'unknown' });
          }
        }
        expired += await repository.inStore(storeId, async (store) => {
          const settings = await store.settings();
          const now = clock.now();
          return store.expire(new Date(now.getTime() - settings.noReplyHours * 60 * 60_000), now);
        });
      }
      return { decided, expired };
    },
  };
}

export type ConfirmationsService = ReturnType<typeof createConfirmationsService>;
