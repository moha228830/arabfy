// The notifications module's route plugin with a test double for its use cases, for the generated
// route tests (TEN-4, TEN-5, SEC-3, PLT-1, PLT-3). What the routes do with the real use cases is asked
// over HTTP in test/notifications/panel.test.ts.
import type { RoutePlugin } from '../../src/kernel/http/routes.ts';
import { notificationsRoutes, type NotificationsApi } from '../../src/modules/notifications/http/notifications-routes.ts';

const NOTIFICATIONS_DOUBLE: NotificationsApi = {
  list: () => Promise.resolve({ items: [], nextCursor: null, unread: 0 }),
  markRead: () => Promise.resolve({ updated: 0 }),
};

export const NOTIFICATIONS_ROUTE_PLUGINS: readonly RoutePlugin[] = [notificationsRoutes({ notifications: NOTIFICATIONS_DOUBLE })];
