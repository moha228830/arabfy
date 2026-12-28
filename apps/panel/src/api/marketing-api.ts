// The panel's calls for the pixels, WhatsApp and cash-on-delivery confirmation (spec 18.16).
import './zod-setup.ts';
import { z } from 'zod';
import type { Http } from './http.ts';

const STATES = ['queued', 'requested', 'delivered', 'confirmed', 'declined', 'no_reply', 'failed'] as const;

export const PixelSettings = z.object({ cookieBanner: z.boolean() });
export type PixelSettings = z.infer<typeof PixelSettings>;

export const ConfirmationSettings = z.object({
  mode: z.enum(['off', 'all', 'risk']),
  riskThreshold: z.number(),
  autoConfirm: z.boolean(),
  autoCancel: z.boolean(),
  noReplyHours: z.number(),
});
export type ConfirmationSettings = z.infer<typeof ConfirmationSettings>;

const times = { requestedAt: z.string().nullable(), deliveredAt: z.string().nullable(), confirmedAt: z.string().nullable(), declinedAt: z.string().nullable(), noReplyAt: z.string().nullable() };
export const ConfirmationRow = z.object({ orderId: z.string(), state: z.enum(STATES), requests: z.number(), ...times });
export type ConfirmationRow = z.infer<typeof ConfirmationRow>;
export const ConfirmationItem = ConfirmationRow.extend({ number: z.number(), totalMinor: z.string(), currency: z.string() });
export const ConfirmationPage = z.object({ items: z.array(ConfirmationItem), nextCursor: z.string().nullable() });
export const ConfirmationOfOrder = z.object({ confirmation: ConfirmationRow.nullable(), canResend: z.boolean() });

const Words = z.object({ ar: z.string(), en: z.string() });
export const WhatsappSetup = z.object({
  installed: z.boolean(),
  webhookUrl: z.string().nullable(),
  verifyToken: z.string().nullable(),
  templates: z.array(z.object({ name: z.string(), params: z.array(z.string()), buttons: z.array(Words), text: Words })),
});
export type WhatsappSetup = z.infer<typeof WhatsappSetup>;

const base = (storeId: string): string => `/v1/stores/${encodeURIComponent(storeId)}/marketing`;

export function createMarketingApi(http: Http) {
  return {
    pixels: (storeId: string) => http.json('GET', `${base(storeId)}/pixels`, { schema: PixelSettings }),
    savePixels: (storeId: string, body: PixelSettings) => http.json('PUT', `${base(storeId)}/pixels`, { body, schema: PixelSettings }),
    confirmationSettings: (storeId: string) => http.json('GET', `${base(storeId)}/confirmation-settings`, { schema: ConfirmationSettings }),
    saveConfirmationSettings: (storeId: string, body: ConfirmationSettings) => http.json('PUT', `${base(storeId)}/confirmation-settings`, { body, schema: ConfirmationSettings }),
    confirmations: (storeId: string, query: { readonly state?: string; readonly cursor?: string }) => http.json('GET', `${base(storeId)}/confirmations`, { query, schema: ConfirmationPage }),
    confirmationOf: (storeId: string, orderId: string) => http.json('GET', `${base(storeId)}/confirmations/${encodeURIComponent(orderId)}`, { schema: ConfirmationOfOrder }),
    resend: (storeId: string, orderId: string) => http.json('POST', `${base(storeId)}/confirmations/${encodeURIComponent(orderId)}/resend`, { schema: z.object({ confirmation: ConfirmationRow }) }),
    whatsapp: (storeId: string) => http.json('GET', `${base(storeId)}/whatsapp`, { schema: WhatsappSetup }),
  };
}
