// What serving a storefront request needs from the outside (spec 11.4, 11.6,
// 11.7), declared here and implemented in infra, so the use case has no idea
// Postgres or Fastify exist.
import type { ResolvedStore } from '../../../../kernel/db/index.ts';
import type { Locale } from '../../domain/contract.ts';
import type { CartSnapshot, ThemeSource } from '../../domain/render-types.ts';
import type { PreviewTokens } from '../preview-token.ts';
import type { VersionStatus } from '../publish-ports.ts';
import type { HandleSubject } from './routes.ts';

/** Host to store: the store's subdomain in, its id and status out. Unknown is `undefined`. */
export interface StoreDirectory {
  resolve(subdomain: string): Promise<ResolvedStore | undefined>;
}

/** The store's page revision (spec 11.6): the one number that moves with anything that changes a public page. A store nothing changed has 0. */
export interface RevisionSource {
  read(storeId: string): Promise<number>;
}

/** The files of theme versions. Versions never change, so what is read once may be kept. */
export interface ThemeStore {
  /** The store's one published version. */
  publishedVersionId(storeId: string): Promise<string | undefined>;
  versionStatus(storeId: string, versionId: string): Promise<VersionStatus | undefined>;
  /** Every text file of the version by path, or undefined when the store has no such version. */
  files(storeId: string, versionId: string): Promise<ThemeSource | undefined>;
  /** One binary file of the version (an image, a font) by its path, e.g. "assets/hero.jpg"; undefined when the version has no such file. */
  binary(storeId: string, versionId: string, path: string): Promise<Uint8Array | undefined>;
}

/** What the cookie names: the shopper's cart at one store, as the theme will read it (spec 10.1). */
export interface CartReader {
  /** `token` is the cookie's value as sent, whatever it is: one that names no cart reads as an empty cart. */
  read(request: { readonly subdomain: string; readonly token: string; readonly locale: Locale }): Promise<CartSnapshot>;
}

/** What a shopper reads of one of the store's policies (return, privacy, contact): the engine draws it inside the theme as a page. */
export interface PolicyPageSource {
  /** Undefined when the policy has no text to show. `locale` is the language asked for; `locale` of the answer is the one drawn. */
  read(storeId: string, kind: string, locale: Locale): Promise<{ readonly locale: Locale; readonly title: string; readonly body: string } | undefined>;
}

export interface LocalizedText {
  readonly ar: string;
  readonly en: string;
}

export type SubjectFacts =
  /** The page names no product, collection or page. */
  | { readonly status: 'none' }
  /** It names one that is not published (or not there). */
  | { readonly status: 'missing' }
  /** It names a product whose handle was changed: the handle it has now (CAT-7). */
  | { readonly status: 'moved'; readonly handle: string }
  | {
      readonly status: 'found';
      /** The product's, collection's or page's id; none for the collection of all products. */
      readonly id?: string | undefined;
      readonly title: LocalizedText;
      readonly description: LocalizedText;
      /** What the merchant wrote for search engines (spec 9.1); an empty text means "none, use the plain one". */
      readonly seo: { readonly title: LocalizedText; readonly description: LocalizedText } | undefined;
      readonly imageSrc: string | undefined;
      /** A product's lowest price: minor units as a whole number in text, and the store's currency. */
      readonly price: { readonly amount: string; readonly currency: string } | undefined;
      /** A page's own template name (`page`, `page.about`). */
      readonly template: string | undefined;
    };

export interface HeadFacts {
  /**
   * The store's page revision (spec 11.6), read FIRST in the head's transaction, before any of the data a
   * page shows. A page is kept under this number, so it must never be newer than the data under it.
   */
  readonly revision: number;
  readonly shop: {
    readonly name: LocalizedText;
    readonly primaryLocale: Locale;
    readonly locales: readonly Locale[];
    /** The owner paused the store: visitors are shown the paused page and nothing of the theme (spec 17). */
    readonly paused: boolean;
  };
  readonly subject: SubjectFacts;
  /** The store's published theme version, when it was asked for (`publishedVersion`) and the store has one. */
  readonly publishedVersionId: string | undefined;
}

export interface HeadOptions {
  /** Also read which version is published, in the same snapshot (a store address; a preview names its own version). */
  readonly publishedVersion: boolean;
  /** Also find what the AI suggested and the merchant has not approved (a preview address only, spec 11.4.1). */
  readonly suggestions: boolean;
}

/** The few published facts the engine's own head needs, read in one short snapshot. */
export interface HeadSource {
  /** Undefined when the store has no profile yet (it cannot be shown). */
  load(
    storeId: string,
    subject: { readonly kind: HandleSubject; readonly handle: string } | undefined,
    options: HeadOptions,
  ): Promise<HeadFacts | undefined>;
}

export type PreviewResolver = Pick<PreviewTokens, 'resolve'>;

export interface StorefrontLog {
  error(event: string, fields: Readonly<Record<string, unknown>>): void;
}

export type { VersionStatus };

/** The pictures of the sample store (themes/sample-media), served in development and tests only. */
export interface SampleMedia {
  /** A file by its name; undefined for anything that is not one of them. */
  read(name: string): Promise<{ readonly body: Uint8Array; readonly contentType: string } | undefined>;
}
