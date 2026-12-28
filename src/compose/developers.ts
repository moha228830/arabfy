// The developers feature (spec 18.12): API keys, webhook endpoints, the consumer that queues their deliveries,
// the job that sends them, and the routes.
import type { Actor, Scope } from '../kernel/actor.ts';
import type { Clock } from '../kernel/clock.ts';
import type { Database } from '../kernel/db/index.ts';
import { AppError, isAppError } from '../kernel/errors.ts';
import { createGuardedFetch, type GuardedFetch } from '../kernel/http/fetch-guard.ts';
import { newId } from '../kernel/ids.ts';
import { safeError } from '../kernel/redact.ts';
import { createSecretStore, type Keyring } from '../kernel/secrets/index.ts';
import type { CatalogService } from '../modules/catalog/index.ts';
import {
  createApiKeyService,
  createDeliveryWorker,
  createWebhookConsumer,
  createWebhookService,
  type ApiKeyService,
  type DeliveryWorker,
  type ResourceReader,
  type SecretVault,
  type WebhookService,
} from '../modules/developers/index.ts';
import { developerRoutes } from '../modules/developers/http/developer-routes.ts';
import { DEVELOPERS_MESSAGES } from '../modules/developers/http/messages.ts';
import { createPostgresDeliveries } from '../modules/developers/infra/postgres-deliveries.ts';
import { createGuardedSender } from '../modules/developers/infra/guarded-sender.ts';
import { createPostgresEndpoints } from '../modules/developers/infra/postgres-endpoints.ts';
import { createPostgresKeys } from '../modules/developers/infra/postgres-keys.ts';
import type { OrdersService } from '../modules/orders/index.ts';
import { createPostgresStores } from '../modules/stores/infra/postgres-stores.ts';
import type { Feature } from './feature.ts';
import { logLine } from './log.ts';

export interface DevelopersComposition {
  readonly keys: ApiKeyService;
  readonly webhooks: WebhookService;
  readonly worker: DeliveryWorker;
  readonly feature: Feature;
}

export interface DevelopersInput {
  readonly db: Database;
  readonly clock: Clock;
  readonly keyring: Keyring | undefined;
  readonly orders: Pick<OrdersService, 'getOrder' | 'paymentLedger' | 'listReturns'>;
  readonly catalog: Pick<CatalogService, 'getProduct' | 'getStock'>;
  /** What sends the deliveries; the program uses the guarded fetch. A test gives one that reaches its own receiver. */
  readonly fetch?: GuardedFetch | undefined;
}

const NO_VAULT: SecretVault = {
  put: () => Promise.reject(new AppError('unavailable', 'webhook.secrets_unavailable')),
  get: () => Promise.reject(new AppError('unavailable', 'webhook.secrets_unavailable')),
  remove: () => Promise.resolve(),
};

/** The resource as its read route shows it: the same use case, called as an app of the store that may only read it. */
function resourceReader(input: Pick<DevelopersInput, 'orders' | 'catalog'>): ResourceReader {
  const { orders, catalog } = input;
  const read: Record<string, (actor: Actor, id: string) => Promise<unknown>> = {
    order: (actor, id) => orders.getOrder(actor, id),
    payments: (actor, id) => orders.paymentLedger(actor, id),
    returns: (actor, id) => orders.listReturns(actor, id),
    product: (actor, id) => catalog.getProduct(actor, id),
    inventory: (actor, id) => catalog.getStock(actor, id),
  };
  return {
    async read({ storeId, endpointId, scope, resource, id }) {
      const actor: Actor = { kind: 'app', id: endpointId, storeId, scopes: new Set<Scope>([scope]) };
      try {
        return (await read[resource]?.(actor, id)) ?? null;
      } catch (error) {
        if (isAppError(error) && error.kind === 'not_found') return null;
        throw error;
      }
    },
  };
}

export function composeDevelopers(input: DevelopersInput): DevelopersComposition {
  const { db, clock } = input;
  const stores = createPostgresStores(db);
  const keys = createApiKeyService({ repository: createPostgresKeys(db), clock, newId, storeStatus: (storeId) => stores.statusOf(storeId) });
  const secrets: SecretVault = input.keyring === undefined ? NO_VAULT : createSecretStore({ db, keyring: input.keyring });
  const webhooks = createWebhookService({ repository: createPostgresEndpoints(db), secrets, clock, newId });
  const deliveries = createPostgresDeliveries(db, clock);
  const worker = createDeliveryWorker({
    repository: deliveries,
    secrets,
    resources: resourceReader(input),
    clock,
    sender: createGuardedSender(input.fetch ?? createGuardedFetch()),
    random: Math.random,
    onError: (error) => logLine('webhooks.failed', { error: safeError(error) }),
  });
  const feature: Feature = {
    id: 'developers',
    routes: [developerRoutes({ keys, webhooks })],
    messages: DEVELOPERS_MESSAGES,
    consumers: [createWebhookConsumer(deliveries)],
    jobs: [
      { name: 'webhook_deliveries', run: () => worker.runDue(), every: 'webhooksMs' },
      { name: 'webhook_sweep', run: () => worker.sweep(), first: 'retentionFirstMs', every: 'retentionMs' },
    ],
    // The deliveries in flight finish before the database closes.
    halt: () => worker.drain(),
  };
  return { keys, webhooks, worker, feature };
}
