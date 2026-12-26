// How the framework talks to a tax invoice app (spec 18.9): the adapter of the `tax_invoice` kind, as shipping-kind.ts is for carriers. This
// kind has no notifications (ZATCA answers the call that reports a document), so the notification steps do nothing; what the base needs is
// to ask whether the app may be removed, and to make the invoicer of a store from its own keys.
import type { AppManifest, AppRuntime, KindAdapter, VerifyOutcome } from '../modules/apps/index.ts';
import type { TaxInvoicers } from '../modules/einvoice/index.ts';
import type { TaxInvoiceApp } from './types.ts';

function appOf(apps: readonly TaxInvoiceApp[], manifest: AppManifest): TaxInvoiceApp {
  const found = apps.find((a) => a.manifest.id === manifest.id);
  if (found === undefined) throw new Error(`no tax invoice app ${manifest.id}`);
  return found;
}

export function createTaxInvoiceKind(apps: readonly TaxInvoiceApp[], einvoice: { hasOpenWork(storeId: string): Promise<boolean> }): KindAdapter {
  return {
    kind: 'tax_invoice',
    verify: (manifest: AppManifest, runtime: AppRuntime): Promise<VerifyOutcome> => appOf(apps, manifest).verify(runtime),
    read: () => Promise.resolve(undefined),
    apply: () => Promise.resolve(),
    hasOpenWork: (storeId) => einvoice.hasOpenWork(storeId),
  };
}

/** The invoicer of a store: made from that store's own keys, for one use. */
export function createStoreTaxInvoicers(
  apps: readonly TaxInvoiceApp[],
  resolve: (storeId: string, appId: string, purpose: 'new' | 'settle' | 'setup') => Promise<{ readonly manifest: AppManifest; readonly runtime: AppRuntime } | undefined>,
): TaxInvoicers {
  return {
    async invoicerFor(storeId, purpose) {
      for (const app of apps) {
        const found = await resolve(storeId, app.manifest.id, purpose);
        if (found !== undefined) return appOf(apps, found.manifest).create(found.runtime);
      }
      return undefined;
    },
  };
}
