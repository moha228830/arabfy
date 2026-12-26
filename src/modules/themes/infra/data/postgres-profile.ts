// The store's profile row (pub_stores_profile), read at most once per render:
// the shop object and every money value (the currency) need it.
import type { RenderSession } from './render-session.ts';

export interface ProfileRow {
  readonly name_ar: string;
  readonly name_en: string;
  readonly currency: string;
  readonly locales: string[];
  readonly primary_locale: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly whatsapp: string | null;
  readonly description_ar: string;
  readonly description_en: string;
  readonly logo_media_id: string | null;
  readonly logo_content_type: string | null;
  /** The store is registered for tax and its prices include it (spec 18.8). */
  readonly taxes_included: boolean;
}

export interface Profile {
  load(): Promise<ProfileRow>;
  currency(): Promise<string>;
}

export function createProfile(session: RenderSession): Profile {
  let loaded: Promise<ProfileRow> | undefined;
  function load(): Promise<ProfileRow> {
    loaded ??= session
      .query<ProfileRow>(
        'SELECT name_ar, name_en, currency, locales, primary_locale, email, phone, whatsapp, description_ar, description_en, logo_media_id, logo_content_type, taxes_included FROM pub_stores_profile',
      )
      .then((r) => {
        const row = r.rows[0];
        if (row === undefined) throw new Error('the store has no profile');
        return row;
      });
    return loaded;
  }
  return { load, currency: async () => (await load()).currency };
}
