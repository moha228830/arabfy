// The webhook endpoints of a store (spec 18.12): the owner's use cases. Sending is delivery.ts.
import { type Actor } from '../../../kernel/actor.ts';
import type { Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { addressProblem } from '../../../kernel/http/ip-guard.ts';
import { newSigningSecret } from '../domain/signature.ts';
import { TEST_TOPIC, topicOf } from '../domain/topics.ts';
import { requireOwner } from './keys.ts';
import type { DeliveryRow, EndpointRepository, EndpointRow, SecretVault } from './ports.ts';

export const MAX_ENDPOINTS = 10;
/** After a rotation the old secret signs beside the new one for this long. */
export const ROTATION_OVERLAP_MS = 24 * 3_600_000;
const URL_MAX = 500;
const LOG_LIMIT = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const secretName = (endpointId: string): string => `webhook.${endpointId}`;
export const previousSecretName = (endpointId: string): string => `webhook.${endpointId}.previous`;

export interface EndpointView {
  readonly id: string;
  readonly url: string;
  readonly topics: readonly string[];
  readonly enabled: boolean;
  readonly disabledReason: string | null;
  readonly createdAt: string;
  readonly previousSecretExpiresAt: string | null;
}

export interface DeliveryView {
  readonly id: string;
  readonly topic: string;
  readonly status: string;
  readonly attempts: number;
  readonly responseStatus: number | null;
  readonly errorCode: string | null;
  readonly durationMs: number | null;
  readonly occurredAt: string;
  readonly lastAttemptAt: string | null;
  readonly nextAttemptAt: string | null;
}

export interface WebhookService {
  list(actor: Actor): Promise<{ readonly endpoints: readonly EndpointView[] }>;
  create(actor: Actor, input: { readonly url: string; readonly topics: readonly string[] }): Promise<{ readonly endpoint: EndpointView; readonly secret: string }>;
  update(actor: Actor, endpointId: string, patch: { readonly url?: string | undefined; readonly topics?: readonly string[] | undefined; readonly enabled?: boolean | undefined }): Promise<EndpointView>;
  rotateSecret(actor: Actor, endpointId: string): Promise<{ readonly secret: string; readonly previousExpiresAt: string }>;
  remove(actor: Actor, endpointId: string): Promise<void>;
  deliveries(actor: Actor, endpointId: string): Promise<{ readonly deliveries: readonly DeliveryView[] }>;
  sendTest(actor: Actor, endpointId: string): Promise<{ readonly deliveryId: string }>;
  resend(actor: Actor, endpointId: string, deliveryId: string): Promise<void>;
}

export interface WebhookDeps {
  readonly repository: EndpointRepository;
  readonly secrets: SecretVault;
  readonly clock: Clock;
  readonly newId: () => string;
}

/** An https address with no credentials and no private address written in it; the name's addresses are checked at each delivery. */
export function checkedUrl(text: string): string {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    throw new AppError('invalid', 'webhook.url_invalid');
  }
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  const literal = /^[0-9.]+$/u.test(host) || host.includes(':');
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.href.length > URL_MAX || host === 'localhost' || host.endsWith('.localhost') || (literal && addressProblem(host) !== undefined)) {
    throw new AppError('invalid', 'webhook.url_invalid');
  }
  return url.href;
}

/** Every topic known, and only those the actor's own scopes allow. */
function checkedTopics(actor: Actor, names: readonly string[]): readonly string[] {
  const topics = [...new Set(names)];
  if (topics.length === 0) throw new AppError('invalid', 'webhook.topics_required');
  for (const name of topics) {
    const topic = topicOf(name);
    if (topic === undefined) throw new AppError('invalid', 'webhook.topic_unknown', { details: { topic: name.slice(0, 60) } });
    if (!actor.scopes.has(topic.scope)) throw new AppError('forbidden', 'actor.scope_missing', { details: { scope: topic.scope } });
  }
  return topics;
}

function view(row: EndpointRow): EndpointView {
  return {
    id: row.id,
    url: row.url,
    topics: row.topics,
    enabled: row.enabled,
    disabledReason: row.disabledReason ?? null,
    createdAt: row.createdAt.toISOString(),
    previousSecretExpiresAt: row.previousSecretExpiresAt?.toISOString() ?? null,
  };
}

function deliveryView(row: DeliveryRow): DeliveryView {
  return {
    id: row.id,
    topic: row.topic,
    status: row.status,
    attempts: row.attempts,
    responseStatus: row.responseStatus ?? null,
    errorCode: row.errorCode ?? null,
    durationMs: row.durationMs ?? null,
    occurredAt: row.occurredAt.toISOString(),
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    nextAttemptAt: row.status === 'pending' ? row.nextAttemptAt.toISOString() : null,
  };
}

export function createWebhookService(deps: WebhookDeps): WebhookService {
  const { repository, secrets, clock } = deps;

  async function found(storeId: string, endpointId: string): Promise<EndpointRow> {
    const row = UUID.test(endpointId) ? await repository.find(storeId, endpointId) : undefined;
    if (row === undefined) throw new AppError('not_found', 'webhook.not_found');
    return row;
  }

  return {
    async list(actor) {
      const owner = requireOwner(actor);
      return { endpoints: (await repository.list(owner.storeId)).map(view) };
    },

    async create(actor, input) {
      const owner = requireOwner(actor);
      const url = checkedUrl(input.url);
      const topics = checkedTopics(owner, input.topics);
      if ((await repository.list(owner.storeId)).length >= MAX_ENDPOINTS) throw new AppError('conflict', 'webhook.too_many', { details: { max: MAX_ENDPOINTS } });
      const id = deps.newId();
      const secret = newSigningSecret();
      await secrets.put(owner.storeId, secretName(id), secret);
      await repository.insert(owner.storeId, { id, url, topics, createdBy: owner.id, at: clock.now() });
      return { endpoint: view(await found(owner.storeId, id)), secret };
    },

    async update(actor, endpointId, patch) {
      const owner = requireOwner(actor);
      await found(owner.storeId, endpointId);
      const url = patch.url === undefined ? undefined : checkedUrl(patch.url);
      const topics = patch.topics === undefined ? undefined : checkedTopics(owner, patch.topics);
      await repository.update(owner.storeId, endpointId, { url, topics, enabled: patch.enabled }, clock.now());
      return view(await found(owner.storeId, endpointId));
    },

    async rotateSecret(actor, endpointId) {
      const owner = requireOwner(actor);
      await found(owner.storeId, endpointId);
      const old = await secrets.get(owner.storeId, secretName(endpointId));
      const secret = newSigningSecret();
      const expiresAt = new Date(clock.now().getTime() + ROTATION_OVERLAP_MS);
      if (old !== undefined) await secrets.put(owner.storeId, previousSecretName(endpointId), old);
      await secrets.put(owner.storeId, secretName(endpointId), secret);
      await repository.setPreviousSecretExpiry(owner.storeId, endpointId, expiresAt, clock.now());
      return { secret, previousExpiresAt: expiresAt.toISOString() };
    },

    async remove(actor, endpointId) {
      const owner = requireOwner(actor);
      await found(owner.storeId, endpointId);
      await repository.remove(owner.storeId, endpointId);
      await secrets.remove(owner.storeId, secretName(endpointId));
      await secrets.remove(owner.storeId, previousSecretName(endpointId));
    },

    async deliveries(actor, endpointId) {
      const owner = requireOwner(actor);
      await found(owner.storeId, endpointId);
      return { deliveries: (await repository.deliveries(owner.storeId, endpointId, LOG_LIMIT)).map(deliveryView) };
    },

    async sendTest(actor, endpointId) {
      const owner = requireOwner(actor);
      const endpoint = await found(owner.storeId, endpointId);
      if (!endpoint.enabled) throw new AppError('conflict', 'webhook.disabled');
      const id = deps.newId();
      await repository.addTest(owner.storeId, endpointId, { id, eventId: deps.newId(), topic: TEST_TOPIC, at: clock.now() });
      return { deliveryId: id };
    },

    async resend(actor, endpointId, deliveryId) {
      const owner = requireOwner(actor);
      const endpoint = await found(owner.storeId, endpointId);
      if (!endpoint.enabled) throw new AppError('conflict', 'webhook.disabled');
      if (!UUID.test(deliveryId) || !(await repository.requeue(owner.storeId, endpointId, deliveryId, clock.now()))) throw new AppError('not_found', 'webhook.delivery_not_found');
    },
  };
}
