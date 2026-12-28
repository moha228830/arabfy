// An in-memory stand-in of Meta's Graph API as the WhatsApp Cloud API and the Conversions API document it: the phone-number
// read, the template send and the events endpoint. Nothing here talks to Meta.
import { createHmac } from 'node:crypto';
import { z } from 'zod';
import type { GuardedFetch } from '../../src/kernel/http/fetch-guard.ts';

export const PHONE_ID = '100000000000001';
export const WABA_ID = '200000000000002';
export const ACCESS_TOKEN = 'test-graph-token-not-real-0001'; // gitleaks:allow (made up)
export const APP_SECRET = 'testappsecret0123456789abcdef';
export const PIXEL_ID = '300000000000003';
export const CAPI_TOKEN = 'test-capi-token-not-real-0001'; // gitleaks:allow (made up)

export interface GraphCall {
  readonly method: string;
  readonly url: URL;
  readonly authorization: string;
  readonly body: unknown;
}

export interface GraphFake {
  readonly fetch: GuardedFetch;
  readonly calls: GraphCall[];
  /** While set, every call answers with this status. */
  failWith: number | undefined;
  /** The template messages accepted, with the id each was given. */
  readonly sent: { readonly id: string; readonly to: string; readonly template: string; readonly language: string; readonly params: string[]; readonly payloads: string[] }[];
  /** The bodies of the events endpoint. */
  readonly events: { readonly pixel: string; readonly data: Record<string, unknown>[] }[];
}

const EVENTS = z.looseObject({ data: z.array(z.record(z.string(), z.unknown())) });
const TEMPLATE = z.looseObject({
  to: z.string(),
  template: z.looseObject({
    name: z.string(),
    language: z.object({ code: z.string() }),
    components: z.array(z.looseObject({ type: z.string(), parameters: z.array(z.looseObject({ text: z.string().optional(), payload: z.string().optional() })) })),
  }),
});

export function graphFake(): GraphFake {
  const calls: GraphCall[] = [];
  const sent: GraphFake['sent'] = [];
  const events: GraphFake['events'] = [];
  let next = 0;
  const fake: GraphFake = {
    calls,
    sent,
    events,
    failWith: undefined,
    fetch: (input, options = {}) => {
      const url = new URL(input);
      const body = options.body === undefined ? undefined : (JSON.parse(Buffer.from(options.body).toString('utf8')) as unknown);
      const headers = options.headers ?? {};
      const authorization = headers['authorization'] ?? headers['Authorization'] ?? '';
      calls.push({ method: options.method ?? 'GET', url, authorization, body });
      const answer = (status: number, json: unknown) =>
        Promise.resolve({ status, ok: status >= 200 && status < 300, url: url.href, contentType: 'application/json', bytes: new TextEncoder().encode(JSON.stringify(json)) });
      if (url.hostname !== 'graph.facebook.com') return answer(599, {});
      if (fake.failWith !== undefined) return answer(fake.failWith, { error: { message: 'unavailable' } });
      const [, , id, edge] = url.pathname.split('/');
      if (edge === 'events') {
        if (authorization !== `Bearer ${CAPI_TOKEN}`) return answer(401, {});
        events.push({ pixel: id ?? '', data: EVENTS.parse(body).data });
        return answer(200, { events_received: 1 });
      }
      if (authorization !== `Bearer ${ACCESS_TOKEN}` || id !== PHONE_ID) return answer(401, { error: { message: 'bad token' } });
      if (edge === undefined) return answer(200, { id: PHONE_ID, display_phone_number: 'test number' });
      if (edge === 'messages') {
        const message = TEMPLATE.parse(body);
        next += 1;
        const wamid = `wamid.test.${String(next)}`;
        const parameters = (type: string) => message.template.components.filter((c) => c.type === type).flatMap((c) => c.parameters);
        sent.push({ id: wamid, to: message.to, template: message.template.name, language: message.template.language.code, params: parameters('body').map((p) => p.text ?? ''), payloads: parameters('button').map((p) => p.payload ?? '') });
        return answer(200, { messaging_product: 'whatsapp', messages: [{ id: wamid }] });
      }
      return answer(404, {});
    },
  };
  return fake;
}

export interface Notification {
  readonly body: Uint8Array;
  readonly headers: Record<string, string>;
}

/** A webhook as Meta signs it: HMAC-SHA256 of the raw body with the app secret. */
export function webhook(value: Record<string, unknown>, secret = APP_SECRET): Notification {
  const body = new TextEncoder().encode(
    JSON.stringify({ object: 'whatsapp_business_account', entry: [{ id: WABA_ID, changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: PHONE_ID }, ...value } }] }] }),
  );
  return { body, headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`, 'content-type': 'application/json' } };
}

export const press = (replyTo: string, answer: 'confirm' | 'cancel', options: { id?: string; at: Date; secret?: string }): Notification =>
  webhook(
    { messages: [{ id: options.id ?? `wamid.in.${replyTo}.${answer}`, timestamp: String(Math.floor(options.at.getTime() / 1000)), type: 'button', context: { id: replyTo }, button: { payload: `cod_${answer}`, text: answer } }] },
    options.secret,
  );

export const delivery = (messageId: string, status: 'sent' | 'delivered' | 'read' | 'failed', at: Date): Notification =>
  webhook({ statuses: [{ id: messageId, status, timestamp: String(Math.floor(at.getTime() / 1000)) }] });
