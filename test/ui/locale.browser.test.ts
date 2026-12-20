// UI-1: every screen in Arabic and in English, with no text of the other language (spec 13.6). The words a merchant
// or a shopper typed are the world's own and are masked; every other string a person is shown or told (text,
// placeholders, labels, titles, picture descriptions, the title bar) must be in the screen's language.
// The list of screens is drawn from the program's routers, themes and policy kinds (screens.ts): a screen the
// program has and the sweep does not visit fails the first test. Run in the `browser` service.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allScreens, coverageProblems } from './screens.ts';
import { foreign, pieces, spacedArabic } from './sweep-checks.ts';
import { NOBEL_KNOWN, NOBEL_SPACES_ARABIC } from './nobel-known.ts';
import { buildWorld, LANGS, type World } from './world.ts';

let world: World;

beforeAll(async () => {
  world = await buildWorld();
}, 420_000);

afterAll(async () => {
  await world?.close();
});

describe('the sweep', () => {
  it('visits every screen the program has', () => {
    expect(coverageProblems()).toEqual([]);
  });
});

describe('each screen is in one language', () => {
  const screens = allScreens();
  for (const lang of LANGS) {
    describe(lang, () => {
      for (const screen of screens) {
        it(screen.id, async () => {
          const page = await screen.open(world, lang);
          const state = await page.evaluate(() => ({ lang: document.documentElement.lang, dir: document.documentElement.dir }));
          expect(state, `${screen.id} ${lang}: the document's language and direction`).toEqual({ lang, dir: lang === 'ar' ? 'rtl' : 'ltr' });
          const shown = await pieces(page, lang);
          expect(shown.length, `${screen.id} ${lang}: nothing was drawn`).toBeGreaterThan(0);
          expect(screen.app === 'nobel' && NOBEL_SPACES_ARABIC ? [] : await spacedArabic(page), `${screen.id} ${lang}: Arabic text with letter-spacing (its letters do not join)`).toEqual([]);
          const known = NOBEL_KNOWN.filter((one) => one.screen === screen.id && one.lang === lang).map((one) => one.text);
          expect(foreign(shown, lang, world.typed, known), `${screen.id} ${lang}: text of the other language`).toEqual([]);
        });
      }
    });
  }

  it('had no script error and no server error anywhere', () => {
    expect(world.problems).toEqual([]);
  });
});
