// «ابدأ مع سنونو»: the ready themes as the page reads them (`GET /api/sanono`,
// apps/web/index.html, `renderSanono`): sections of themes, each theme a card
// with its name, its line and its price. Built from the themes module's starter
// list, so a theme appears here exactly when it ships.
import * as words from '../domain/start-messages.ts';
import { Refusal } from './refusal.ts';
import type { StarterTheme } from './start-ports.ts';

interface Bilingual {
  readonly ar: string;
  readonly en: string;
}

export interface CatalogTheme {
  readonly id: string;
  readonly name: Bilingual;
  readonly blurb: Bilingual;
  readonly available: true;
  readonly tier: 'free';
  readonly tierLabel: Bilingual;
  readonly exampleId: string;
  readonly version: number;
  /** Every starter is free in the first version (spec 22, decision 8). */
  readonly priceUnits: 0;
  /** The page draws the card's picture from `/example-previews/<id>/<version>/shot-<ar|en>.webp` when this is true (http/preview-routes.ts serves it). */
  readonly hasPreview: boolean;
  /** The theme's own colours and fonts: the start form opens on them, and sends `theme` for each one the merchant keeps. */
  readonly look?: { readonly brand: string; readonly accent: string; readonly fontAr: string; readonly fontEn: string };
}

export interface CatalogSection {
  readonly id: string;
  readonly label: Bilingual;
  readonly soon: 0;
  readonly themes: readonly CatalogTheme[];
}

export interface Catalog {
  /** Absent while there is no theme. */
  readonly defaultSection?: string;
  readonly sections: readonly CatalogSection[];
  /** The page offers «ابدأ» only while a theme can be started. */
  readonly startable: boolean;
}

const SECTION_LABELS: Readonly<Record<string, Bilingual>> = {
  restaurant: { ar: 'مطاعم', en: 'Restaurants' },
  cafe: { ar: 'كافيهات', en: 'Cafés' },
  flowers: { ar: 'زهور', en: 'Flowers' },
  gifts: { ar: 'هدايا', en: 'Gifts' },
  fashion: { ar: 'أزياء', en: 'Fashion' },
  beauty: { ar: 'عناية وجمال', en: 'Beauty' },
  toys: { ar: 'ألعاب وأطفال', en: 'Toys & kids' },
  electronics: { ar: 'إلكترونيات', en: 'Electronics' },
  general: { ar: 'متجر عام', en: 'General store' },
};

const FREE: Bilingual = { ar: 'مجاني', en: 'Free' };

function cardOf(theme: StarterTheme): CatalogTheme {
  return {
    id: theme.id,
    name: theme.name,
    blurb: theme.description,
    available: true,
    tier: 'free',
    tierLabel: FREE,
    exampleId: theme.id,
    version: 1,
    priceUnits: theme.priceUnits,
    hasPreview: theme.previewPath !== undefined,
    ...(theme.look === undefined ? {} : { look: theme.look }),
  };
}

export function catalogOf(themes: readonly StarterTheme[]): Catalog {
  const sections = new Map<string, CatalogTheme[]>();
  for (const theme of themes) {
    const list = sections.get(theme.category) ?? [];
    list.push(cardOf(theme));
    sections.set(theme.category, list);
  }
  const ordered: CatalogSection[] = [...sections].map(([id, list]) => ({
    id,
    label: SECTION_LABELS[id] ?? { ar: id, en: id },
    soon: 0,
    themes: list,
  }));
  const first = ordered[0];
  return { ...(first === undefined ? {} : { defaultSection: first.id }), sections: ordered, startable: themes.length > 0 };
}

/** One theme's card; «no such theme» for an id the platform does not ship. */
export function themeCard(themes: readonly StarterTheme[], id: string): CatalogTheme {
  const found = themes.find((theme) => theme.id === id);
  if (found === undefined) throw new Refusal(404, words.THEME_NOT_FOUND);
  return cardOf(found);
}
