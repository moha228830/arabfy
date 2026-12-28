// The pixels', confirmations' and WhatsApp set-up routes with test doubles for their use cases, for the generated route tests.
// What they do with the real use cases is asked in test/pixels, test/confirmations and test/whatsapp.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { DEFAULT_SETTINGS } from '../../src/modules/confirmations/index.ts';
import { confirmationRoutes } from '../../src/modules/confirmations/http/routes.ts';
import { whatsappRoutes } from '../../src/modules/notifications/http/whatsapp-routes.ts';
import { pixelRoutes } from '../../src/modules/pixels/http/routes.ts';

const CONFIRMATION = { orderId: '99999999-9999-4999-8999-999999999999', state: 'queued', requests: 0, outcome: null, createdAt: new Date(0), requestedAt: null, deliveredAt: null, confirmedAt: null, declinedAt: null, noReplyAt: null } as const;

export const MARKETING_ROUTE_PLUGINS: readonly RoutePlugin[] = [
  pixelRoutes({ pixels: { getSettings: () => Promise.resolve({ cookieBanner: false }), saveSettings: () => Promise.resolve({ cookieBanner: false }) } }),
  confirmationRoutes({
    confirmations: {
      getSettings: () => Promise.resolve(DEFAULT_SETTINGS),
      saveSettings: () => Promise.resolve(DEFAULT_SETTINGS),
      list: () => Promise.resolve({ items: [], nextCursor: null }),
      get: () => Promise.resolve({ confirmation: null, canResend: false }),
      resend: () => Promise.resolve({ confirmation: CONFIRMATION }),
    },
  }),
  whatsappRoutes({ info: () => Promise.resolve({ installed: false, webhookUrl: null, verifyToken: null, templates: [] }) }),
];
