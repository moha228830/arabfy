// The accent colour and font a store lends the checkout host's pages, read from its published theme's settings.
// A subdomain that names no store, or a store with no published theme, gets the engine's own look.
import { pageStyleOf, NO_STYLE, onAccent, type PageStyle } from '../domain/page-style.ts';
export { NO_STYLE, onAccent, type PageStyle };
import { isValidSubdomain } from '../../../kernel/http/subdomain.ts';
import type { SessionsContext } from './sessions.ts';

export async function styleOf(ctx: SessionsContext, subdomain: string): Promise<PageStyle> {
  if (!isValidSubdomain(subdomain)) return NO_STYLE;
  const store = await ctx.stores.resolve(subdomain);
  if (store === undefined || store.status === 'deleted') return NO_STYLE;
  return pageStyleOf(await ctx.sessions.inStore(store.id, (tx) => tx.themeSettings()));
}
