// Counting a visit (spec 18.11, TRF-1 to TRF-9). Nothing here keeps the address or the browser's name: they are read
// to make the day's hash and the device class, and dropped. A bot's hit is not written at all.
import { randomBytes, randomUUID } from 'node:crypto';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { deviceOf, isBot } from '../domain/agents.ts';
import type { Beacon } from '../domain/hit.ts';
import { sourceOf } from '../domain/sources.ts';
import { dayOf, SALT_BYTES, visitorHash } from '../domain/visitor.ts';
import type { TrafficWriter } from './ports.ts';

/** Who asked, as the listener saw it. Never stored. */
export interface Visit {
  readonly storeId: string;
  readonly ip: string;
  readonly userAgent: string;
  /** The store's own host: a referrer of its own is no source. */
  readonly host: string;
}

export interface CartVisit extends Visit {
  readonly cartTokenHash: string;
  readonly variantId?: string | undefined;
}

export interface TrafficRecorder {
  view(visit: Visit, beacon: Beacon): Promise<void>;
  cartAdd(visit: CartVisit): Promise<void>;
  checkout(visit: CartVisit): Promise<void>;
}

export interface RecorderDeps {
  readonly writer: TrafficWriter;
  readonly clock?: Clock;
}

export function createTrafficRecorder(deps: RecorderDeps): TrafficRecorder {
  const clock = deps.clock ?? systemClock;
  // disposable-cache: one day's salt, read from the database that owns it; a process that loses it reads it again
  let salt: { readonly day: string; readonly value: Buffer } | undefined;
  const saltOf = async (storeId: string, day: string): Promise<Buffer> => {
    if (salt?.day !== day) salt = { day, value: await deps.writer.salt(storeId, day, () => randomBytes(SALT_BYTES)) };
    return salt.value;
  };
  const hashOf = async (visit: Visit, at: Date): Promise<Buffer> => visitorHash(await saltOf(visit.storeId, dayOf(at)), visit.storeId, visit.ip, visit.userAgent);

  const commerce = async (kind: 'cart_add' | 'checkout', visit: CartVisit): Promise<void> => {
    if (isBot(visit.userAgent)) return;
    const at = clock.now();
    await deps.writer.commerce(visit.storeId, { at, visitor: await hashOf(visit, at), cartTokenHash: visit.cartTokenHash, kind, variantId: visit.variantId, device: deviceOf(visit.userAgent) });
  };

  return {
    async view(visit, beacon) {
      if (isBot(visit.userAgent)) return;
      const at = clock.now();
      await deps.writer.view(visit.storeId, {
        at,
        visitor: await hashOf(visit, at),
        newSessionId: randomUUID(),
        page: beacon.page,
        subjectId: beacon.subjectId,
        source: sourceOf({ referrerHost: beacon.referrerHost, ownHost: visit.host, utmSource: beacon.utmSource, utmMedium: beacon.utmMedium }),
        utmSource: beacon.utmSource,
        utmMedium: beacon.utmMedium,
        utmCampaign: beacon.utmCampaign,
        device: deviceOf(visit.userAgent),
      });
    },
    cartAdd: (visit) => commerce('cart_add', visit),
    checkout: (visit) => commerce('checkout', visit),
  };
}
