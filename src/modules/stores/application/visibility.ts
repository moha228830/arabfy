// Who sees a storefront (SEC-11): only an active store is shown to the public;
// the others are hidden and say noindex, so a search engine keeps them out.
import { isPubliclyVisible, type StoreStatus } from '../domain/lifecycle.ts';
import { parseUuid } from '../domain/store.ts';
import type { StoresContext } from './context.ts';

export interface StorefrontVisibility {
  readonly status: StoreStatus;
  readonly public: boolean;
  readonly noindex: boolean;
}

export async function storefrontVisibility(ctx: StoresContext, storeId: string): Promise<StorefrontVisibility | undefined> {
  const id = parseUuid(storeId);
  if (id === undefined) return undefined;
  const status = await ctx.repository.statusOf(id);
  if (status === undefined) return undefined;
  const visible = isPubliclyVisible(status);
  return { status, public: visible, noindex: !visible };
}
