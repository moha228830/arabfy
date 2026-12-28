// The renderer's request and result (spec §11.6). Plain data both ways, so a
// request crosses into a worker thread and a result comes back by structured
// clone. The worker builds its StorefrontData from `data` itself.
import type { Locale } from './contract.ts';

/** Theme files by path (e.g. "sections/hero.liquid"). Text files as strings, binaries excluded. */
export type ThemeSource = Readonly<Record<string, string>>;

export type DataSourceRef =
  | { readonly kind: 'sample' }
  | {
      readonly kind: 'store';
      readonly storeId: string;
      /** Where the store's uploaded pictures are served (the logo of its profile is printed with it); absent in a render that has no host (the gate). */
      readonly mediaOrigin?: string;
      /**
       * Also read what the AI suggested and the merchant has not approved (spec 11.4.1), each marked `suggested`.
       * Set only for a preview address, by the storefront use case from the host's token; a store address never sets it.
       */
      readonly suggestions?: boolean;
    };

/** One line of the shopper's cart as the theme reads it. Money is minor units (a whole number), like every price a theme sees. */
export interface CartSnapshotItem {
  readonly variantId: string;
  readonly productHandle: string;
  /** In the request's language. */
  readonly title: string;
  readonly variantTitle: string;
  /** The picture's address, if the product has one. */
  readonly imageSrc: string | undefined;
  /** What the price already holds (the variant's and the add-ons'), unit price. */
  readonly price: number;
  readonly linePrice: number;
  readonly quantity: number;
  /** Unique per line of the cart: the variant for a plain line, the variant and the start of its key for another. */
  readonly key: string;
  readonly note: string;
  /** The add-ons chosen, named in the request's language, each with its price difference in minor units. */
  readonly addons: readonly { readonly group: string; readonly name: string; readonly price: number }[];
  /** The unit of a line sold by weight; '' for a piece. */
  readonly unit: string;
  readonly minQuantity: number;
  readonly maxQuantity: number;
  readonly quantityStep: number;
  readonly preorder: boolean;
  readonly preorderExpectedOn: string | undefined;
}

/** A line that left the cart on its own since the shopper last looked (archived, or sold out). */
export interface CartSnapshotNotice {
  readonly code: 'line_removed_unavailable' | 'line_removed_sold_out' | 'quantity_capped' | 'addons_changed';
  readonly variantId: string;
  readonly title: string;
  /** For a line brought down to what can be ordered: that most. */
  readonly max?: number;
}

/**
 * The shopper's cart, read before the render and handed to it as plain data, so the worker
 * never reads a cart itself (spec 10.1, 11.6). Present only when the request carried a cart cookie.
 */
export interface CartSnapshot {
  readonly itemCount: number;
  readonly currency: string;
  readonly totalPrice: number;
  readonly items: readonly CartSnapshotItem[];
  readonly notices: readonly CartSnapshotNotice[];
  /** The points an order of this cart would earn (spec 18.14); absent when the store gives none. */
  readonly loyaltyPoints?: number;
}

export interface RenderRequest {
  /** Cache and log key; also used to look the theme up when `files` is absent. */
  readonly themeVersionId: string;
  readonly files: ThemeSource;
  /** A template name from templates/ ("index", "product", "page.about"). */
  readonly template: string;
  readonly locale: Locale;
  /** The request path, e.g. "/products/oud". */
  readonly path: string;
  /** Allowed query parameters only, already filtered and sorted. */
  readonly query: Readonly<Record<string, string>>;
  /** The handle the route resolved (product, collection or page), if any. */
  readonly handle: string | undefined;
  readonly data: DataSourceRef;
  /** `content_for_header` comes from the engine, never from the theme (§11.3). */
  readonly head: string;
  /** The request's cart; absent for a shopper with no cart cookie, and for the gate's and the preview's own renders. */
  readonly cart?: CartSnapshot;
  /** The store's policy this page shows, when the path is one (`/policies/return`): drawn as the theme's `page`, its text from the policies module, not from a page of the store. */
  readonly policyPage?: { readonly title: string; readonly body: string; readonly url: string };
}

export type RenderFailure =
  /** The external timer killed the worker (§11.6). */
  | { readonly kind: 'timeout' }
  /** More than LIMITS.queriesPerPage loads. */
  | { readonly kind: 'budget'; readonly queries: number }
  | { readonly kind: 'output_too_large'; readonly bytes: number }
  /** A parse or render error inside liquidjs, including its own limits. */
  | { readonly kind: 'liquid'; readonly message: string; readonly file: string | undefined }
  | { readonly kind: 'missing_template'; readonly template: string }
  /** The data source failed (database down, bad store). Not the theme's fault: the gate must not blame the theme for it. */
  | {
      readonly kind: 'data';
      readonly message: string;
      /**
       * The database was busy or gone (a cancelled statement, no connection left, a reset socket):
       * it may pass in a moment, so the visitor is asked to come back (503) instead of shown an error (500).
       * Absent for any other data failure.
       */
      readonly transient?: boolean;
    };

export type RenderResult =
  | { readonly ok: true; readonly html: string; readonly queries: number; readonly ms: number }
  | { readonly ok: false; readonly failure: RenderFailure; readonly ms: number };

export interface Renderer {
  render(request: RenderRequest): Promise<RenderResult>;
  /** Stops all workers; pending renders resolve as timeout. */
  close(): Promise<void>;
}
