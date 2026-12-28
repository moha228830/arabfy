// Which views a render reads (spec 11.4.1, 5.2). A store address reads the pub_* views: published data only.
// A preview address reads the prev_* views (migration 0040): the same rows, plus what the AI suggested and the
// merchant has not approved, each with `suggested` true. The choice is made once, from the render request, and
// nothing a visitor sends reaches it: the preview flag is set by the use case from the host's token.
export interface DataViews {
  readonly products: string;
  readonly variants: string;
  readonly images: string;
  readonly collectionProducts: string;
  readonly collections: string;
  readonly entries: string;
  readonly pages: string;
  readonly addonGroups: string;
  readonly addonOptions: string;
  readonly fieldDefs: string;
  readonly fieldValues: string;
  /** Approved reviews and their averages (spec 18.15): the same in a preview, a review is real data. */
  readonly reviews: string;
  readonly ratings: string;
  /** The `suggested` column of a view's rows: the real one in preview, a constant false where the view has none. */
  suggested(alias: string): string;
}

export const PUBLISHED_VIEWS: DataViews = {
  products: 'pub_catalog_products',
  variants: 'pub_catalog_variants',
  images: 'pub_catalog_product_images',
  collectionProducts: 'pub_catalog_collection_products',
  collections: 'pub_catalog_collections',
  entries: 'pub_content_entries',
  pages: 'pub_content_pages',
  addonGroups: 'pub_catalog_addon_groups',
  addonOptions: 'pub_catalog_addon_options',
  fieldDefs: 'pub_catalog_field_defs',
  fieldValues: 'pub_catalog_field_values',
  reviews: 'pub_product_reviews',
  ratings: 'pub_product_ratings',
  suggested: () => 'false AS suggested',
};

export const PREVIEW_VIEWS: DataViews = {
  products: 'prev_catalog_products',
  variants: 'prev_catalog_variants',
  images: 'prev_catalog_product_images',
  collectionProducts: 'prev_catalog_collection_products',
  collections: 'prev_catalog_collections',
  entries: 'prev_content_entries',
  pages: 'prev_content_pages',
  addonGroups: 'prev_catalog_addon_groups',
  addonOptions: 'prev_catalog_addon_options',
  fieldDefs: 'prev_catalog_field_defs',
  fieldValues: 'prev_catalog_field_values',
  reviews: 'pub_product_reviews',
  ratings: 'pub_product_ratings',
  suggested: (alias) => `${alias}.suggested`,
};

export const viewsFor = (suggestions: boolean): DataViews => (suggestions ? PREVIEW_VIEWS : PUBLISHED_VIEWS);
