// The developers module's route plugin with test doubles for its use cases, for the generated route tests (TEN-4, TEN-5, SEC-3,
// PLT-1, PLT-3). What the routes do with the real use cases is asked over HTTP in test/developers/.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { developerRoutes } from '../../src/modules/developers/http/developer-routes.ts';
import type { ApiKeyService, EndpointView, KeyView, WebhookService } from '../../src/modules/developers/index.ts';

const ID = '99999999-9999-4999-8999-999999999999';
const AT = '2030-01-01T00:00:00.000Z';

const KEY: KeyView = { id: ID, name: 'double', publicId: '0'.repeat(16), scopes: ['read_products'], createdAt: AT, expiresAt: null, revokedAt: null, lastUsedAt: null };
const ENDPOINT: EndpointView = { id: ID, url: 'https://example.com/hook', topics: ['order.created'], enabled: true, disabledReason: null, createdAt: AT, previousSecretExpiresAt: null };

const KEYS_DOUBLE: ApiKeyService = {
  list: () => Promise.resolve({ keys: [KEY] }),
  create: () => Promise.resolve({ key: KEY, token: 'double' }),
  revoke: () => Promise.resolve(),
  authenticate: () => Promise.resolve(undefined),
};

const WEBHOOKS_DOUBLE: WebhookService = {
  list: () => Promise.resolve({ endpoints: [ENDPOINT] }),
  create: () => Promise.resolve({ endpoint: ENDPOINT, secret: 'double' }),
  update: () => Promise.resolve(ENDPOINT),
  rotateSecret: () => Promise.resolve({ secret: 'double', previousExpiresAt: AT }),
  remove: () => Promise.resolve(),
  deliveries: () => Promise.resolve({ deliveries: [] }),
  sendTest: () => Promise.resolve({ deliveryId: ID }),
  resend: () => Promise.resolve(),
};

export const DEVELOPERS_ROUTE_PLUGINS: readonly RoutePlugin[] = [developerRoutes({ keys: KEYS_DOUBLE, webhooks: WEBHOOKS_DOUBLE })];
