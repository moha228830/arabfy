// UI-2: every screen at 360, 390, 768, 1024, 1280, 1440 and 1920 wide, in Arabic and in English, with no
// sideways scroll and no interactive element that leaves the screen or lies over another (spec 13.6). The screen
// is opened once per language and resized through the seven widths, the way a window is. Nothing is saved as a
// picture unless a screen fails: then one screenshot of the first failing width goes to test/ui/__failures__/.
// Run in the `browser` service.
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allScreens, coverageProblems } from './screens.ts';
import { NOBEL_LAYOUT_KNOWN } from './nobel-known.ts';
import { layout } from './sweep-checks.ts';
import { buildWorld, LANGS, type World } from './world.ts';

const WIDTHS = [360, 390, 768, 1024, 1280, 1440, 1920] as const;
const FAILURES = fileURLToPath(new URL('./__failures__/', import.meta.url));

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

describe('each screen fits every width', () => {
  const screens = allScreens();
  for (const lang of LANGS) {
    describe(lang, () => {
      for (const screen of screens) {
        it(screen.id, async () => {
          const page = await screen.open(world, lang);
          const problems: string[] = [];
          let shot = false;
          for (const width of WIDTHS) {
            await page.setViewportSize({ width, height: width < 600 ? 800 : 900 });
            await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
            const found = (await layout(page)).filter((line) => !NOBEL_LAYOUT_KNOWN.some((k) => k.screen === screen.id && k.text.test(line)));
            if (found.length > 0 && !shot) {
              shot = true;
              mkdirSync(FAILURES, { recursive: true });
              await page.screenshot({ path: `${FAILURES}${screen.id.replaceAll(':', '-')}.${lang}.${String(width)}.png`, fullPage: true });
            }
            problems.push(...found.map((line) => `${String(width)}: ${line}`));
          }
          await page.setViewportSize({ width: 1280, height: 900 });
          expect(problems, `${screen.id} ${lang}`).toEqual([]);
        });
      }
    });
  }

  it('had no script error and no server error anywhere', () => {
    expect(world.problems).toEqual([]);
  });
});
