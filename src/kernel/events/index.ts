// Public surface of the kernel events module (the outbox).
export { appendEvent } from './append.ts';
export { assertSafePayload, FORBIDDEN_KEY_WORDS, validateEvent } from './envelope.ts';
export type { EventPayload, NewEvent, PayloadValue } from './envelope.ts';
export { createDispatcher } from './dispatcher.ts';
export type {
  ConsumerContext,
  DeadEvent,
  DeliveredEvent,
  Dispatcher,
  DispatcherOptions,
  EventConsumer,
  RunOptions,
  RunSummary,
} from './dispatcher.ts';
