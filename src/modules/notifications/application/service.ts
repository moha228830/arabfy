// The merchant's panel notifications (spec 14): list them, and mark them read. A reader sees the kinds
// their scopes cover (an order notice needs orders, a stock notice needs inventory, a build result needs
// the studio), in the store of the actor and no other.
import { requireScope, type Actor } from '../../../kernel/actor.ts';
import { AppError } from '../../../kernel/errors.ts';
import { panelMessage, PANEL_KIND_SCOPE } from '../domain/panel-text.ts';
import { PANEL_KINDS, type Locale, type PanelKind, type PanelParams } from '../domain/types.ts';
import type { NotificationsContext } from './context.ts';

export const MAX_PAGE = 100;
const DEFAULT_PAGE = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export interface ListInput {
  readonly limit?: number;
  readonly cursor?: string;
  readonly unreadOnly?: boolean;
  readonly language?: Locale;
}

export interface NotificationView {
  readonly id: string;
  readonly kind: PanelKind;
  readonly message: string;
  readonly params: PanelParams;
  readonly createdAt: Date;
  readonly readAt: Date | null;
}

export interface NotificationPage {
  readonly items: NotificationView[];
  readonly nextCursor: string | null;
  readonly unread: number;
}

export interface NotificationsService {
  list(actor: Actor, input: ListInput): Promise<NotificationPage>;
  markRead(actor: Actor, input: { readonly ids?: readonly string[] }): Promise<{ readonly updated: number }>;
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { at: Date; id: string } {
  const [iso = '', id = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const at = new Date(iso);
  if (Number.isNaN(at.getTime()) || !UUID.test(id)) throw new AppError('invalid', 'notifications.cursor_invalid');
  return { at, id };
}

/** The kinds this actor may read. */
function kindsOf(actor: Actor): PanelKind[] {
  return PANEL_KINDS.filter((kind) => actor.scopes.has(PANEL_KIND_SCOPE[kind]));
}

export function createNotificationsService(ctx: NotificationsContext): NotificationsService {
  return {
    async list(actor, input) {
      requireScope(actor, actor.storeId, 'read_orders');
      const limit = input.limit ?? DEFAULT_PAGE;
      if (!Number.isInteger(limit) || limit < 1 || limit > MAX_PAGE) throw new AppError('invalid', 'notifications.page_invalid');
      const before = input.cursor === undefined ? undefined : decodeCursor(input.cursor);
      const kinds = kindsOf(actor);
      const language = input.language ?? 'ar';
      return ctx.db.withStore(actor.storeId, async (tx) => {
        const rows = await ctx.repository.listPanel(tx, { kinds, unreadOnly: input.unreadOnly === true, limit: limit + 1, ...(before === undefined ? {} : { before }) });
        const page = rows.slice(0, limit);
        const last = page.at(-1);
        return {
          items: page.map((r) => ({ id: r.id, kind: r.kind, message: panelMessage(r.kind, r.params, language), params: r.params, createdAt: r.createdAt, readAt: r.readAt })),
          nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last.createdAt, last.id) : null,
          unread: await ctx.repository.unreadCount(tx, kinds),
        };
      });
    },

    async markRead(actor, input) {
      requireScope(actor, actor.storeId, 'write_orders');
      const ids = input.ids?.filter((id) => UUID.test(id));
      if (input.ids !== undefined && input.ids.length > MAX_PAGE) throw new AppError('invalid', 'notifications.page_invalid');
      const kinds = kindsOf(actor);
      return ctx.db.withStore(actor.storeId, async (tx) => ({
        updated: await ctx.repository.markRead(tx, { ...(ids === undefined ? {} : { ids }), kinds, at: ctx.clock.now() }),
      }));
    },
  };
}
