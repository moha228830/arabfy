// The developer calls of the panel (spec 18.12): the store's API keys and its webhook addresses with their delivery log.
// A token or a signing secret is in the answer that makes it and in no other.
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const Key = z.object({ id: z.string(), name: z.string(), publicId: z.string(), scopes: z.array(z.string()), createdAt: z.string(), expiresAt: z.string().nullable(), revokedAt: z.string().nullable(), lastUsedAt: z.string().nullable() });
export type ApiKey = z.infer<typeof Key>;
const KeyList = z.object({ keys: z.array(Key) });
const KeyMade = z.object({ key: Key, token: z.string() });

const Endpoint = z.object({ id: z.string(), url: z.string(), topics: z.array(z.string()), enabled: z.boolean(), disabledReason: z.string().nullable(), createdAt: z.string(), previousSecretExpiresAt: z.string().nullable() });
export type Endpoint = z.infer<typeof Endpoint>;
const EndpointList = z.object({ endpoints: z.array(Endpoint) });
const EndpointMade = z.object({ endpoint: Endpoint, secret: z.string() });
const Updated = z.object({ endpoint: Endpoint });
const Rotated = z.object({ secret: z.string(), previousExpiresAt: z.string() });

const Delivery = z.object({ id: z.string(), topic: z.string(), status: z.string(), attempts: z.number(), responseStatus: z.number().nullable(), errorCode: z.string().nullable(), durationMs: z.number().nullable(), occurredAt: z.string(), lastAttemptAt: z.string().nullable(), nextAttemptAt: z.string().nullable() });
export type Delivery = z.infer<typeof Delivery>;
const Log = z.object({ deliveries: z.array(Delivery) });

const e = encodeURIComponent;
const store = (storeId: string): string => `/v1/stores/${e(storeId)}`;
const hook = (storeId: string, id: string): string => `${store(storeId)}/webhooks/${e(id)}`;

export function createDevelopersApi(http: Http) {
  return {
    keys: (storeId: string) => http.json('GET', `${store(storeId)}/api-keys`, { schema: KeyList }),
    createKey: (storeId: string, body: { readonly name: string; readonly scopes: readonly string[]; readonly expiresAt?: string | undefined }) => http.json('POST', `${store(storeId)}/api-keys`, { body, schema: KeyMade }),
    revokeKey: (storeId: string, keyId: string) => http.empty('POST', `${store(storeId)}/api-keys/${e(keyId)}/revoke`, { body: {} }),
    endpoints: (storeId: string) => http.json('GET', `${store(storeId)}/webhooks`, { schema: EndpointList }),
    addEndpoint: (storeId: string, body: { readonly url: string; readonly topics: readonly string[] }) => http.json('POST', `${store(storeId)}/webhooks`, { body, schema: EndpointMade }),
    updateEndpoint: (storeId: string, id: string, body: { readonly url?: string; readonly topics?: readonly string[]; readonly enabled?: boolean }) => http.json('PATCH', hook(storeId, id), { body, schema: Updated }),
    rotateSecret: (storeId: string, id: string) => http.json('POST', `${hook(storeId, id)}/rotate-secret`, { body: {}, schema: Rotated }),
    removeEndpoint: (storeId: string, id: string) => http.empty('DELETE', hook(storeId, id)),
    deliveries: (storeId: string, id: string) => http.json('GET', `${hook(storeId, id)}/deliveries`, { schema: Log }),
    sendTest: (storeId: string, id: string) => http.json('POST', `${hook(storeId, id)}/test`, { body: {}, schema: z.object({ deliveryId: z.string() }) }),
    resend: (storeId: string, id: string, deliveryId: string) => http.json('POST', `${hook(storeId, id)}/deliveries/${e(deliveryId)}/resend`, { body: {}, schema: z.object({}) }),
  };
}
