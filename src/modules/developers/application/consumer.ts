// The outbox consumer that queues the deliveries (spec 18.12): one row per subscribed endpoint, in the event's own
// transaction. Nothing is sent here; a background job sends later.
import type { ConsumerContext, EventConsumer } from '../../../kernel/events/index.ts';
import { TOPICS, topicOf } from '../domain/topics.ts';
import type { DeliveryRepository } from './ports.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export function createWebhookConsumer(repository: Pick<DeliveryRepository, 'fanOut'>): EventConsumer {
  return {
    name: 'webhooks',
    types: TOPICS.map((t) => t.name),
    delivery: 'every',
    async handle(context: ConsumerContext) {
      const { event } = context;
      const topic = topicOf(event.type);
      if (topic === undefined) return;
      const id = topic.idFrom === 'entity' ? event.entityId : event.payload[topic.idFrom];
      if (typeof id !== 'string' || !UUID.test(id)) return;
      await repository.fanOut(context, { topic: topic.name, resourceId: id });
    },
  };
}
