// The theme contract (spec §11.1–§11.3), version 1. Everything a theme may be
// made of and may use is listed here; the renderer and the gate both read this
// file, so a rule cannot be enforced in one place and forgotten in the other.
//
// Changes are additive only within a version (§11.2): add a tag, a filter, an
// object field or a limit relaxation here; never remove or change a meaning.
// A breaking change adds CONTRACT_VERSION 2 next to 1.

export const CONTRACT_VERSION = 1;

/**
 * The additions inside version 1 (§11.2), counted. 1 = the catalog of spec 18.5: a product's brand, tags, add-on groups, custom fields
 * (`attributes`), pre-order, weight unit and quantity limits; a variant's own picture, barcode and weight; a collection's parent,
 * children and filters (`filter.<key>` in the query); a cart line's key, note, add-ons and limits; the `addons[]` and `note` fields of
 * the `cart_add` form. A theme written before it keeps working: it reads none of these.
 */
export const CONTRACT_MINOR = 1;

/** Top-level folders and the extensions allowed in each (§11.1). SVG is banned. */
export const THEME_FOLDERS: Readonly<Record<string, readonly string[]>> = {
  layout: ['.liquid'],
  templates: ['.json'],
  sections: ['.liquid'],
  snippets: ['.liquid'],
  assets: ['.css', '.js', '.png', '.jpg', '.jpeg', '.webp', '.avif', '.woff2'],
  config: ['.json'],
  locales: ['.json'],
};

/** Files every theme must have, besides one template per REQUIRED_TEMPLATES name. */
export const REQUIRED_FILES = [
  'layout/theme.liquid',
  'config/settings_schema.json',
  'config/settings_data.json',
  'locales/ar.json',
  'locales/en.json',
] as const;

export const REQUIRED_TEMPLATES = ['index', 'product', 'collection', 'cart', 'page', 'search', '404'] as const;
export type RequiredTemplate = (typeof REQUIRED_TEMPLATES)[number];

/** The layout must output both of these (§11.5 b1). */
export const LAYOUT_REQUIRED_OUTPUTS = ['content_for_header', 'content_for_layout'] as const;

export const LOCALES = ['ar', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

/**
 * Tags a theme may use (§11.3). Standard liquidjs tags not listed here are
 * unregistered or refused by the gate (b3): no `include` (use `render`), no
 * `layout`/`block` inheritance, no `liquid`-file reads outside snippets.
 */
export const ALLOWED_TAGS = [
  'assign', 'capture', 'case', 'comment', 'cycle', 'decrement', 'echo', 'for',
  'if', 'increment', 'liquid', 'raw', 'render', 'tablerow', 'unless', 'break',
  'continue',
  // Engine tags (implemented by the renderer, not by liquidjs):
  'section', 'sections', 'schema', 'paginate', 'form', 'style',
] as const;

/** Filters a theme may use. None takes a regular expression from the theme. */
export const ALLOWED_FILTERS = [
  // standard
  'abs', 'append', 'at_least', 'at_most', 'capitalize', 'ceil', 'compact', 'concat',
  'date', 'default', 'divided_by', 'downcase', 'escape', 'escape_once', 'first',
  'floor', 'join', 'json', 'last', 'lstrip', 'map', 'minus', 'modulo', 'newline_to_br',
  'plus', 'prepend', 'remove', 'remove_first', 'replace', 'replace_first', 'reverse',
  'round', 'rstrip', 'size', 'slice', 'sort', 'sort_natural', 'split', 'strip',
  'strip_html', 'strip_newlines', 'times', 'truncate', 'truncatewords', 'uniq',
  'upcase', 'url_decode', 'url_encode', 'where',
  // engine
  'money', 'money_without_currency', 't', 'asset_url', 'image_url', 'img_tag',
  'stylesheet_tag', 'script_tag', 'link_to', 'within', 'default_pagination',
] as const;

/** Section and theme setting types a `{% schema %}` may declare (theme-liquid.md). */
export const SETTING_TYPES = [
  'text', 'textarea', 'richtext', 'number', 'range', 'checkbox', 'select', 'color',
  'image_picker', 'url', 'product', 'collection', 'content_type',
] as const;

/**
 * Setting types whose value is words a visitor reads. Such a value is one string for both languages, or
 * `{ ar?, en? }` with one string per language (§11.4.1); the page shows the value of its own language.
 */
export const LOCALIZED_SETTING_TYPES = ['text', 'textarea', 'richtext'] as const satisfies readonly (typeof SETTING_TYPES)[number][];

/**
 * Block types the engine keeps for itself (§15.1). `@app` is the place an app fills later: a section schema may
 * list it, a template may place it, and in this version the engine renders it as nothing. A theme declares it with
 * no settings of its own, and no other type may begin with `@`.
 */
export const APP_BLOCK_TYPE = '@app';
export const RESERVED_BLOCK_TYPES = [APP_BLOCK_TYPE] as const;

/** `{% form '<type>' %}` types the engine implements (§11.3). */
export const FORM_TYPES = ['cart_add', 'cart_update', 'cart_contact', 'checkout', 'contact', 'newsletter'] as const;
export type FormType = (typeof FORM_TYPES)[number];

/** Global objects a template can read (§11.3). Nothing else is in scope. */
export const THEME_OBJECTS = [
  'shop', 'product', 'collection', 'collections', 'cart', 'page', 'content',
  'search', 'settings', 'section', 'block', 'request', 'routes', 'paginate',
  'content_for_header', 'content_for_layout', 'template', 'form', 'forloop',
] as const;

/** Numbers from §11.5 b5, §11.6 and §16. One place, so tests and code agree. */
export const LIMITS = {
  textFileBytes: 256 * 1024,
  imageFileBytes: 2 * 1024 * 1024,
  themeBytes: 30 * 1024 * 1024,
  fileCount: 500,
  /** External kill timer for one render (§16). */
  renderTimeoutMs: 2000,
  /** liquidjs' own cooperative limits: a second layer, never the only one (§11.6). */
  liquidRenderLimitMs: 1500,
  liquidMemoryLimit: 50_000_000,
  liquidParseLimit: 1_000_000,
  outputBytes: 2 * 1024 * 1024,
  renderDepth: 10,
  /** Data loads per page and items per list (§11.6). */
  queriesPerPage: 40,
  itemsPerPage: 48,
  /** Gate timeouts (§16, provisional until measured in m1). */
  gateTotalMs: 120_000,
  previewTokenTtlMs: 2 * 60 * 60 * 1000,
  /** Consecutive render kills before a store's theme is flagged (§11.6). */
  killsBeforeFlag: 5,
} as const;
