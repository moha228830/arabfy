// The outbox consumer that turns the events the platform already announces into
// funnel events (spec 18). It reads only the envelope and the payload, which carry
// ids and tokens by rule (EVT-2), so no personal data can reach the funnel.
// Writes happen in the event's own transaction through the recorder's `inTx`
// door; the event's id is the funnel event's id, so a redelivery adds nothing.
import type { ConsumerContext, DeliveredEvent, EventConsumer } from '../../../kernel/events/index.ts';
import type { FunnelEvent } from '../domain/funnel.ts';

export type WriteInTx = (context: ConsumerContext, event: FunnelEvent) => Promise<void>;

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** The funnel events one announced event stands for (none for a type the funnel does not count). */
export function funnelEventsOf(event: DeliveredEvent, at: Date): readonly FunnelEvent[] {
  const base = { id: event.id, at, storeRef: event.storeId };
  switch (event.type) {
    case 'store.created':
      return [{ ...base, kind: 'store_created', accountId: textOf(event.payload['ownerId']) }];
    case 'theme.published':
      return [{ ...base, kind: 'store_published' }];
    case 'product.changed':
      return event.payload['change'] === 'created' ? [{ ...base, kind: 'product_added', subjectId: event.entityId }] : [];
    case 'order.created':
      return [{ ...base, kind: 'order_placed', subjectId: event.entityId }];
    case 'order.confirmed':
      return [{ ...base, kind: 'order_confirmed', subjectId: event.entityId }];
    case 'order.status_changed':
      return event.payload['status'] === 'expired' ? [{ ...base, kind: 'order_expired', subjectId: event.entityId }] : [];
    case 'studio.job_finished': {
      const outcome = event.payload['outcome'];
      if (outcome !== 'done' && outcome !== 'failed') return [];
      const built: FunnelEvent = { ...base, kind: outcome === 'done' ? 'build_succeeded' : 'build_failed', subjectId: event.entityId };
      // A finished edit is also an AI edit; its id is derived so the two rows never collide.
      return outcome === 'done' && event.payload['kind'] === 'edit' ? [built, { ...base, id: editIdOf(event.id), kind: 'ai_edit', subjectId: event.entityId }] : [built];
    }
    default:
      return [];
  }
}

/** A second, stable id for the same event: flips the last hex digit's high bit. */
function editIdOf(id: string): string {
  const last = id.slice(-1);
  const flipped = ((Number.parseInt(last, 16) + 8) % 16).toString(16);
  return `${id.slice(0, -1)}${flipped}`;
}

export const FUNNEL_EVENT_TYPES = ['store.created', 'theme.published', 'product.changed', 'order.created', 'order.confirmed', 'order.status_changed', 'studio.job_finished'] as const;

export function createFunnelConsumer(write: WriteInTx, now: () => Date): EventConsumer {
  return {
    name: 'funnel',
    types: FUNNEL_EVENT_TYPES,
    delivery: 'every',
    async handle(context) {
      for (const event of funnelEventsOf(context.event, now())) await write(context, event);
    },
  };
}
