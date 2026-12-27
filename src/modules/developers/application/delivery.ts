// The sending of the queued deliveries (spec 18.12). One endpoint is sent to by one sender at a time, so a slow address
// holds only its own slot; many endpoints are sent to at once, and a run returns without waiting for them. A sender takes
// the endpoint for a few seconds and renews it; if the process dies the hold runs out and the delivery, still pending, is
// sent again with the same id (at least once).
import type { Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { MAX_ATTEMPTS, SWITCH_OFF_AFTER, retryDelayMs } from '../domain/retry.ts';
import { SIGNATURE_HEADERS, signatureOf } from '../domain/signature.ts';
import { topicOf } from '../domain/topics.ts';
import type { ClaimedDelivery, ClaimedEndpoint, DeliveryRepository, ResourceReader, SecretVault, Sender } from './ports.ts';
import { previousSecretName, secretName } from './webhooks.ts';

export const DELIVERY_TIMEOUT_MS = 5000;
/** A hold on an endpoint outlives one attempt and no more. */
const HOLD_MS = 30_000;
const MAX_IN_FLIGHT = 50;
/** Deliveries one sender does before it gives the endpoint back, so that a busy one cannot keep a slot for ever. */
const PER_TURN = 20;
const KEEP_MS = 30 * 24 * 3_600_000;

export interface DeliveryDeps {
  readonly repository: DeliveryRepository;
  readonly secrets: SecretVault;
  readonly resources: ResourceReader;
  readonly clock: Clock;
  readonly sender: Sender;
  /** 0 to 1, for the jitter. */
  readonly random: () => number;
  readonly onError: (error: unknown) => void;
}

export interface DeliveryWorker {
  /** Starts senders for what is due and returns how many it started; it does not wait for them. */
  runDue(): Promise<number>;
  /** Waits for the senders in flight. */
  drain(): Promise<void>;
  /** Deletes old log rows. */
  sweep(): Promise<number>;
}

export function createDeliveryWorker(deps: DeliveryDeps): DeliveryWorker {
  const { repository, clock } = deps;
  const inFlight = new Set<Promise<void>>();

  async function bodyOf(storeId: string, endpointId: string, delivery: ClaimedDelivery): Promise<string> {
    const topic = topicOf(delivery.topic);
    const data =
      topic === undefined || delivery.resourceId === undefined
        ? null
        : await deps.resources.read({ storeId, endpointId, scope: topic.scope, resource: topic.resource, id: delivery.resourceId });
    return JSON.stringify({
      topic: delivery.topic,
      event_id: delivery.eventId,
      occurred_at: delivery.occurredAt.toISOString(),
      resource: topic === undefined ? null : { type: topic.resource, id: delivery.resourceId ?? null },
      data: data ?? null,
    });
  }

  async function signingSecrets(storeId: string, endpointId: string, endpoint: ClaimedEndpoint): Promise<string[]> {
    const current = await deps.secrets.get(storeId, secretName(endpointId));
    if (current === undefined) throw new AppError('internal', 'webhook.secret_missing');
    const overlap = endpoint.previousSecretExpiresAt !== undefined && endpoint.previousSecretExpiresAt > clock.now();
    const previous = overlap ? await deps.secrets.get(storeId, previousSecretName(endpointId)) : undefined;
    return previous === undefined ? [current] : [current, previous];
  }

  async function send(storeId: string, endpointId: string, endpoint: ClaimedEndpoint, delivery: ClaimedDelivery): Promise<{ switchedOff: boolean }> {
    const started = performance.now();
    let responseStatus: number | undefined;
    let errorCode: string | undefined;
    try {
      const body = await bodyOf(storeId, endpointId, delivery);
      const timestamp = Math.floor(clock.now().getTime() / 1000);
      ({ responseStatus, errorCode } = await deps.sender.send(endpoint.url, {
        body,
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Arabfy-Webhooks/1',
          [SIGNATURE_HEADERS.id]: delivery.id,
          [SIGNATURE_HEADERS.topic]: delivery.topic,
          [SIGNATURE_HEADERS.timestamp]: String(timestamp),
          [SIGNATURE_HEADERS.signature]: signatureOf(await signingSecrets(storeId, endpointId, endpoint), timestamp, body),
        },
        timeoutMs: DELIVERY_TIMEOUT_MS,
      }));
    } catch (error) {
      deps.onError(error);
      errorCode = 'internal';
    }
    const ok = errorCode === undefined;
    const attempts = delivery.attempts + 1;
    const delay = ok || attempts >= MAX_ATTEMPTS ? undefined : retryDelayMs(attempts, deps.random());
    const now = clock.now();
    return repository.record(
      storeId,
      endpointId,
      delivery.id,
      { ok, responseStatus, errorCode, durationMs: Math.round(performance.now() - started), retryAt: delay === undefined ? undefined : new Date(now.getTime() + delay) },
      now,
      SWITCH_OFF_AFTER,
    );
  }

  async function serve(storeId: string, endpointId: string, endpoint: ClaimedEndpoint): Promise<void> {
    try {
      for (let turn = 0; turn < PER_TURN; turn += 1) {
        const delivery = await repository.nextDue(storeId, endpointId, clock.now());
        if (delivery === undefined) return;
        await repository.renew(storeId, endpointId, new Date(clock.now().getTime() + HOLD_MS));
        const { switchedOff } = await send(storeId, endpointId, endpoint, delivery);
        if (switchedOff) return;
      }
    } finally {
      await repository.release(storeId, endpointId);
    }
  }

  return {
    async runDue() {
      const free = MAX_IN_FLIGHT - inFlight.size;
      if (free <= 0) return 0;
      const due = await repository.dueEndpoints(clock.now(), free);
      let started = 0;
      for (const { storeId, endpointId } of due) {
        const endpoint = await repository.claim(storeId, endpointId, clock.now(), new Date(clock.now().getTime() + HOLD_MS));
        if (endpoint === undefined) continue;
        const sending: Promise<void> = serve(storeId, endpointId, endpoint)
          .catch((error: unknown) => deps.onError(error))
          .finally(() => inFlight.delete(sending));
        inFlight.add(sending);
        started += 1;
      }
      return started;
    },
    async drain() {
      while (inFlight.size > 0) await Promise.all(inFlight);
    },
    sweep: () => repository.sweep(new Date(clock.now().getTime() - KEEP_MS)),
  };
}
