// Meta's Conversions API (spec 18.16): the Purchase the server reports beside the browser's, with the same event id, so Meta
// counts it once. `user_data` carries hashed values only: the SHA-256 of the order id always (an opaque id, so the field is
// never empty), and of the phone and e-mail only when the base says the shopper agreed to marketing. The action source is
// `system_generated`: the server holds no browser to speak of.
import { createHash } from 'node:crypto';
import type { AppRuntime } from '../../modules/apps/index.ts';
import { META_GRAPH_HOST } from './pixels.ts';

export const META_GRAPH_VERSION = 'v23.0';

export interface PurchaseEvent {
  readonly eventId: string;
  readonly at: Date;
  /** Minor units as digits, with its ISO currency. */
  readonly value: string;
  readonly currency: string;
  readonly phone?: string | undefined;
  readonly email?: string | undefined;
}

export type CapiResult = { readonly ok: true } | { readonly ok: false; readonly permanent: boolean; readonly code: string };

const hash = (value: string): string => createHash('sha256').update(value).digest('hex');

/** Meta's normalisation: an e-mail trimmed and lower-cased; a phone as digits with the country code, no plus and no leading zeros. */
export function hashedUser(event: Pick<PurchaseEvent, 'eventId' | 'phone' | 'email'>): Record<string, string[]> {
  const email = event.email?.trim().toLowerCase() ?? '';
  const phone = (event.phone ?? '').replace(/[^0-9]/gu, '').replace(/^0+/u, '');
  return {
    external_id: [hash(event.eventId)],
    ...(email === '' ? {} : { em: [hash(email)] }),
    ...(phone === '' ? {} : { ph: [hash(phone)] }),
  };
}

export async function sendPurchase(runtime: AppRuntime, event: PurchaseEvent & { readonly valueText: number }): Promise<CapiResult> {
  const token = runtime.secrets['access_token'];
  const pixel = runtime.settings['pixel_id'];
  if (token === undefined || pixel === undefined) return { ok: false, permanent: true, code: 'not_configured' };
  const answer = await runtime.http.request({
    method: 'POST',
    url: `https://${META_GRAPH_HOST}/${META_GRAPH_VERSION}/${pixel}/events`,
    headers: { authorization: `Bearer ${token}` },
    json: {
      data: [
        {
          event_name: 'Purchase',
          event_time: Math.floor(event.at.getTime() / 1000),
          event_id: event.eventId,
          action_source: 'system_generated',
          user_data: hashedUser(event),
          custom_data: { currency: event.currency, value: event.valueText },
        },
      ],
    },
  });
  if (answer.ok) return { ok: true };
  const permanent = answer.status >= 400 && answer.status < 500 && answer.status !== 429 && answer.status !== 408;
  return { ok: false, permanent, code: `http_${answer.status}` };
}
