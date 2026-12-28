// Pixels (spec 18.16): what a store's pages load, the merchant's consent switch, the once-per-order claim of the browser's
// Purchase, and the job that reports the purchase to Meta from the server. No name, phone, e-mail or address is ever given to
// a browser; the server event carries hashes, and hashes of the shopper only when they agreed to marketing.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import type { EventConsumer } from '../../../kernel/events/index.ts';
import { isCurrencyCode } from '../../../kernel/money/currencies.ts';
import { formatMoney, money } from '../../../kernel/money/money.ts';
import { isEnded } from '../../orders/index.ts';
import { PIXEL_CLAIM_PATH, PIXEL_SCRIPT_PATH, type Loader, type PixelDefinition, type PolicySources, type StorePixels } from '../domain/pixel.ts';
import type { PixelsRepository, PixelsTx, ServerEvents } from './ports.ts';

export { PIXEL_CLAIM_PATH, PIXEL_SCRIPT_PATH };

export const MAX_EVENT_ATTEMPTS = 8;
/** A purchase is claimed only on the day the order was made: the tracking link opened weeks later counts nothing. */
export const CLAIM_WINDOW_MS = 24 * 60 * 60_000;
const BATCH = 20;
const HOLD_MS = 10 * 60_000;

export const eventBackoff = (failures: number): number => Math.min(60_000 * 2 ** (failures - 1), 60 * 60_000);

/** An amount in major units as a number, the shape the providers take. */
export function major(minor: string, currency: string): number {
  return isCurrencyCode(currency) ? Number(formatMoney(money(BigInt(minor), currency))) : Number(minor);
}

export interface PixelSettings {
  readonly cookieBanner: boolean;
}

export interface PixelsDeps {
  readonly repository: PixelsRepository;
  readonly definitions: readonly PixelDefinition[];
  readonly events: ServerEvents;
  readonly clock?: Clock;
  readonly log?: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

export interface Purchase {
  readonly eventId: string;
  readonly value: number;
  readonly currency: string;
}

async function pixelsOf(tx: PixelsTx, definitions: readonly PixelDefinition[]): Promise<StorePixels | undefined> {
  const enabled = await tx.enabled();
  const ids: Partial<Record<Loader, string>> = {};
  const sources: { script: string[]; connect: string[]; img: string[]; frame: string[] } = { script: [], connect: [], img: [], frame: [] };
  for (const pixel of definitions) {
    const id = enabled.find((e) => e.appId === pixel.appId)?.settings[pixel.idField];
    if (id === undefined || id === '') continue;
    ids[pixel.loader] = id;
    const added: PolicySources = pixel.csp(id);
    for (const key of ['script', 'connect', 'img', 'frame'] as const) for (const source of added[key]) if (!sources[key].includes(source)) sources[key].push(source);
  }
  return Object.keys(ids).length === 0 ? undefined : { ids, banner: await tx.banner(), sources };
}

export function createPixelsService(deps: PixelsDeps) {
  const { repository, definitions, events } = deps;
  const clock = deps.clock ?? systemClock;
  const log = deps.log ?? (() => undefined);

  /** The server event is queued with the order when Meta's app is on and holds a token. */
  const consumer: EventConsumer = {
    name: 'meta-server-events',
    types: ['order.created'],
    delivery: 'every',
    async handle({ event }) {
      await repository.inStore(event.storeId, async (tx) => {
        if ((await tx.enabled()).some((p) => p.appId === 'meta_pixel' && p.hasToken)) await tx.queueServerEvent(event.entityId, clock.now());
      });
    },
  };

  return {
    consumer,

    /** The store's currency, for a value a page shows. */
    async currencyOf(storeId: string): Promise<string | undefined> {
      return repository.inStore(storeId, (tx) => tx.currency());
    },

    /** The pixels of a store's pages, or undefined when it has none enabled: then nothing is added and nothing is opened. */
    async forStore(storeId: string): Promise<StorePixels | undefined> {
      return repository.inStore(storeId, (tx) => pixelsOf(tx, definitions));
    },

    async getSettings(actor: Actor | undefined): Promise<PixelSettings> {
      const who = requireScope(actor, actor?.storeId ?? '', 'read_marketing');
      return repository.inStore(who.storeId, async (tx) => ({ cookieBanner: await tx.banner() }));
    },

    async saveSettings(actor: Actor | undefined, input: PixelSettings): Promise<PixelSettings> {
      const who = requireScope(actor, actor?.storeId ?? '', 'write_marketing');
      await repository.inStore(who.storeId, (tx) => tx.saveBanner(input.cookieBanner, clock.now()));
      return input;
    },

    /** The browser's claim of an order's Purchase: the event once, for the order of this tracking token, then never again. */
    async claimPurchase(storeId: string, token: string): Promise<Purchase | undefined> {
      return repository.inStore(storeId, async (tx) => {
        const order = await tx.orderByToken(token);
        const at = clock.now();
        if (order === undefined || isEnded(order.status) || at.getTime() - order.createdAt.getTime() > CLAIM_WINDOW_MS) return undefined;
        if ((await pixelsOf(tx, definitions)) === undefined || !(await tx.claimPurchase(order.orderId, at))) return undefined;
        return { eventId: order.orderId, value: major(order.totalMinor, order.currency), currency: order.currency };
      });
    },

    /** The worker: the server events that are due. A failure waits and is tried again; it never touches the order. */
    async sendDue(): Promise<{ readonly sent: number; readonly failed: number; readonly dead: number }> {
      const total = { sent: 0, failed: 0, dead: 0 };
      for (const storeId of (await repository.storesDue(clock.now())).slice(0, 200)) {
        const now = clock.now();
        const due = await repository.inStore(storeId, (tx) => tx.takeDue(now, BATCH, new Date(now.getTime() + HOLD_MS)));
        for (const row of due) {
          const order = await repository.inStore(storeId, (tx) => tx.orderForEvent(row.orderId));
          if (order === undefined) {
            await repository.inStore(storeId, (tx) => tx.markSkipped(row.orderId));
            continue;
          }
          let result;
          try {
            result = await events.send(storeId, {
              orderId: order.orderId,
              at: order.createdAt,
              totalMinor: order.totalMinor,
              value: major(order.totalMinor, order.currency),
              currency: order.currency,
              phone: order.consent ? order.phone : undefined,
              email: order.consent ? order.email : undefined,
            });
          } catch (error) {
            result = { ok: false as const, permanent: false, code: error instanceof Error ? error.name : 'send_error' };
          }
          await repository.inStore(storeId, async (tx) => {
            if (result === undefined) return tx.markSkipped(row.orderId);
            if (result.ok) {
              total.sent += 1;
              return tx.markSent(row.orderId, clock.now());
            }
            const attempts = row.attempts + 1;
            const dead = result.permanent || attempts >= MAX_EVENT_ATTEMPTS;
            if (dead) {
              total.dead += 1;
              log('pixels.server_event_dead', { store: storeId, order: row.orderId, code: result.code });
            } else total.failed += 1;
            return tx.markFailed(row.orderId, { attempts, next: new Date(clock.now().getTime() + eventBackoff(attempts)), dead, code: result.code.slice(0, 60) });
          });
        }
      }
      return total;
    },
  };
}

export type PixelsService = ReturnType<typeof createPixelsService>;
