// The ready themes and the "start from a template" contract (spec 12.1, THM-9).
//
// A starter is a theme folder under `themes/<id>/` that the platform ships. Starting
// from one copies its files into the store as a new theme version, writes the
// merchant's choices into `config/settings_data.json` through a fixed allow-list
// (never free text into a template), passes the full gate, and publishes it as
// the store's first version. No model is involved.
//
// Who calls this: the compat module, for `GET /api/sanono` and
// `POST /api/sanono/:id/start` (spec 13.3). The compat module creates the store
// first (stores service), then calls `applyStarter`.

/** A colour as `#rrggbb`, lower case. Anything else is refused before it reaches a theme. */
export type HexColour = `#${string}`;

/** The two languages a store can show. */
export type StarterLocale = 'ar' | 'en';

export interface StarterSummary {
  /** The folder name under `themes/`, e.g. `base`. Stable: the page keeps it in links. */
  readonly id: string;
  readonly name: { readonly ar: string; readonly en: string };
  readonly description: { readonly ar: string; readonly en: string };
  /** The kind of shop it suits, e.g. `restaurant`, `fashion`, `general`. */
  readonly category: string;
  /** A path to a preview picture shipped with the theme, served by the platform; absent when the theme has none. */
  readonly previewPath?: string;
  /** Every starter is free in the first version (spec 22, decision 8). */
  readonly priceUnits: 0;
  /** The theme's own colours and fonts, which the start form opens on; absent for a theme that has no designed look of its own. */
  readonly look?: { readonly brand: string; readonly accent: string; readonly fontAr: string; readonly fontEn: string };
}

/**
 * What the merchant chose in the page's form, already validated by the caller.
 * Fonts are names from the platform font list (`STARTER_FONTS`); a name the list
 * does not have is refused by the caller, never guessed.
 */
export interface StarterChoices {
  readonly storeName: { readonly ar: string; readonly en?: string };
  /** `primary` is the brand colour; `secondary` the second colour of the chosen palette. Absent: the merchant kept the theme's own colours. */
  readonly palette?: { readonly primary: HexColour; readonly secondary: HexColour };
  /** A language's font; an absent one keeps the theme's own. */
  readonly fonts: { readonly ar?: string; readonly en?: string };
  readonly defaultLanguage: StarterLocale;
  /** The store's WhatsApp number in international form (`+974…`), or absent. */
  readonly whatsapp?: string;
  /** Opening hours as plain text, shown escaped. */
  readonly hours?: { readonly ar: string; readonly en?: string };
  /** A media id of a logo the caller already uploaded through the media module, or absent. */
  readonly logoMediaId?: string;
}

export interface ApplyStarterInput {
  readonly storeId: string;
  readonly starterId: string;
  readonly choices: StarterChoices;
  /** Who started it, for the audit and the theme version's author. */
  readonly actor: { readonly kind: 'account'; readonly id: string };
  /**
   * The merchant saw the warning and agreed: on a store that has a live theme the starter becomes a working draft that
   * replaces the design (the data stays) and the live store changes only when he publishes. Without it that store is refused.
   */
  readonly confirmReplace?: boolean;
}

export type ApplyStarterResult =
  /** `published`: the store had no live theme, so its first one went live; otherwise the theme is the working draft only (spec 11.4.1) and the live one is untouched. */
  | { readonly ok: true; readonly themeVersionId: string; readonly published: boolean }
  /** `unknown_starter`; `gate_failed` (a bug in a shipped theme, logged); `draft_moved` (someone changed the working draft while the theme was being checked: nothing was overwritten). */
  | { readonly ok: false; readonly reason: 'unknown_starter' | 'gate_failed' | 'draft_moved' }
  /** The store has a live theme and the caller did not say the merchant confirmed the replacement: nothing was checked or saved. */
  | { readonly ok: false; readonly reason: 'confirm_required' };

export interface Starters {
  list(): readonly StarterSummary[];
  applyStarter(input: ApplyStarterInput): Promise<ApplyStarterResult>;
}

/**
 * The platform font list: the only font names a starter accepts. Each one is a
 * font the platform serves itself (no font from another site, spec 11.5).
 * The themes agent fills the files; the names here are the page's own lists.
 */
export const STARTER_FONTS = {
  ar: ['Tajawal', 'Cairo', 'Almarai', 'IBM Plex Sans Arabic', 'Readex Pro', 'El Messiri'],
  en: ['Inter', 'Poppins', 'Montserrat', 'Playfair Display', 'Tajawal'],
} as const;
