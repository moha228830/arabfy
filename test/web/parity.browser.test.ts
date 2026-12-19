// UI-4 (landing, sign-in sheet, home): Arabfy's page against nobel's, in real Chromium, at 390 and 1440,
// in Arabic and in English.
//
// Method. Two servers show the same page code. The first is Arabfy (rig.ts): the files of apps/web, its
// CSP, its compat routes, a real database. The second serves nobel's own `web/` as it was at the UPSTREAM
// commit (ARABFY_NOBEL_WEB: a directory holding those files; made with
// `git -C <nobel> archive <commit> web | tar -x`), and answers `/api` the way nobel does: `/api/me` and
// `/api/projects` from nobel's recorded answers (test/compat/fixtures/nobel-shapes.json, with only the
// project's own name, id and dates replaced), every other route handed to Arabfy so both pages hold the
// same session and the same data. Nobel's page then has the regions of spec 13.2 removed (hidden-list.ts,
// the one list the hidden-items test reads too), so a pixel and a position that differ are a difference
// nobody agreed to.
//
// Two comparisons on each screen: the structure (every box with its tag, id, own text and rectangle)
// and the pixels (full-page screenshots, differing pixels counted in a canvas). Both must be equal.
// On a difference the two screenshots are saved to test/web/__diff__/.
import { mkdirSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HIDDEN_CSS } from './hidden-list.ts';
import { startPageRig, type PageRig } from './rig.ts';

const NOBEL_WEB = process.env['ARABFY_NOBEL_WEB'];
const SHAPES: unknown = JSON.parse(readFileSync(new URL('../compat/fixtures/nobel-shapes.json', import.meta.url), 'utf8'));

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

/** The first project of an answer `{ projects: [...] }`. */
function firstProject(body: unknown): Record<string, unknown> {
  const projects = recordOf(body)['projects'];
  return Array.isArray(projects) ? recordOf(projects[0]) : {};
}

function recorded(route: string): Record<string, unknown> {
  return recordOf(recordOf(SHAPES)[route]);
}
const DIFF_DIR = fileURLToPath(new URL('./__diff__/', import.meta.url));

const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
};

let rig: PageRig;
let browser: Browser;
let nobel: { server: Server; origin: string } | undefined;
let token = '';
let mine: Record<string, unknown> = {};

function staticServer(root: string): Promise<{ server: Server; origin: string }> {
  const server = createServer((request, response) => {
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://x').pathname);
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    if (!file.startsWith(root) || !existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, origin: `http://127.0.0.1:${String(typeof address === 'object' && address !== null ? address.port : 0)}` });
    });
  });
}

async function api(path: string, init: RequestInit = {}): Promise<unknown> {
  const reply = await fetch(`${rig.origin}${path}`, { ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` } });
  const body: unknown = await reply.json();
  return body;
}

beforeAll(async () => {
  if (NOBEL_WEB === undefined) return;
  rig = await startPageRig();
  browser = await chromium.launch();
  nobel = await staticServer(NOBEL_WEB);
  const registered: unknown = await (await fetch(`${rig.origin}/api/auth/register`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'parity@example.com', password: 'correct horse battery' }) })).json();
  token = String(recordOf(registered)['sessionToken']);
  await api('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'متجر العطور' }) });
  mine = firstProject(await api('/api/projects'));
});

afterAll(async () => {
  if (NOBEL_WEB === undefined) return;
  await browser.close();
  await rig.close();
  nobel?.server.close();
});

/** Nobel's own answers for the two routes whose content is the account's, the rest forwarded to Arabfy. */
async function fakeNobelApi(context: BrowserContext): Promise<void> {
  await context.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/me') {
      await route.fulfill({ json: { ...recorded('/api/me'), email: 'parity@example.com' } });
      return;
    }
    if (request.method() === 'GET' && url.pathname === '/api/projects') {
      const nobelsProject = firstProject(recorded('/api/projects'));
      const own = Object.fromEntries(['projectId', 'name', 'state', 'stateLabel', 'createdAt', 'changedAt', 'lastActiveAt', 'slug', 'starred'].map((key) => [key, mine[key]]));
      await route.fulfill({ json: { projects: [{ ...nobelsProject, ...own }] } });
      return;
    }
    const reply = await fetch(`${rig.origin}${url.pathname}${url.search}`, {
      method: request.method(),
      headers: request.headers(),
      ...(request.postData() === null ? {} : { body: request.postData() ?? '' }),
    });
    await route.fulfill({ status: reply.status, body: Buffer.from(await reply.arrayBuffer()), headers: { 'content-type': reply.headers.get('content-type') ?? 'application/json' } });
  });
}

async function open(origin: string, language: 'ar' | 'en', width: number, signedIn: boolean, nobelPage: boolean): Promise<Page> {
  const context = await browser.newContext({ locale: language, viewport: { width, height: width > 600 ? 900 : 844 }, reducedMotion: 'reduce', deviceScaleFactor: 1 });
  if (nobelPage) await fakeNobelApi(context);
  const page = await context.newPage();
  await page.addInitScript(
    ({ lang, session }) => {
      if (lang === 'en') localStorage.setItem('nobel.uiLanguage', 'en');
      if (session !== '') localStorage.setItem('nobel.session', session);
    },
    { lang: language, session: signedIn ? token : '' },
  );
  await page.goto(`${origin}/`);
  await page.waitForSelector(signedIn ? '#hero-input' : '#ld-signup');
  await page.waitForLoadState('networkidle');
  // Motion and the blinking caret are the things allowed to differ between two screenshots of one page, so both are stopped on both pages.
  await page.addStyleTag({ content: `*,*::before,*::after{caret-color:transparent !important;animation:none !important;transition:none !important}${nobelPage ? HIDDEN_CSS : ''}` });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForTimeout(700);
  return page;
}

interface Box {
  readonly key: string;
  readonly text: string;
  readonly rect: string;
}

async function structure(page: Page): Promise<Box[]> {
  return page.evaluate(() => {
    const out: { key: string; text: string; rect: string }[] = [];
    for (const el of document.body.querySelectorAll('*')) {
      if (['SCRIPT', 'STYLE', 'TEMPLATE'].includes(el.tagName)) continue;
      const rects = el.getClientRects();
      if (rects.length === 0) continue;
      const r = el.getBoundingClientRect();
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join('').replaceAll(/\s+/gu, ' ').trim();
      out.push({ key: `${el.tagName.toLowerCase()}#${el.id}.${[...el.classList].slice(0, 3).join('.')}`, text: own, rect: [r.x, r.y, r.width, r.height].map((n) => Math.round(n)).join(',') });
    }
    return out;
  });
}

/** How many pixels differ by more than a few levels, counted in a canvas of a blank page. */
async function pixelsDiffering(helper: Page, a: Buffer, b: Buffer): Promise<{ count: number; box: string }> {
  return helper.evaluate(
    async ({ left, right }) => {
      const [one, two] = await Promise.all(
        [left, right].map(async (data) => {
          const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const context = canvas.getContext('2d');
          if (context === null) throw new Error('no canvas');
          context.drawImage(bitmap, 0, 0);
          return context.getImageData(0, 0, bitmap.width, bitmap.height);
        }),
      );
      if (one === undefined || two === undefined) throw new Error('no images');
      if (one.width !== two.width || one.height !== two.height) return { count: Number.MAX_SAFE_INTEGER, box: `sizes ${String(one.width)}x${String(one.height)} vs ${String(two.width)}x${String(two.height)}` };
      let count = 0;
      let x0 = one.width;
      let y0 = one.height;
      let x1 = 0;
      let y1 = 0;
      for (let i = 0; i < one.data.length; i += 4) {
        if (Math.abs((one.data[i] ?? 0) - (two.data[i] ?? 0)) + Math.abs((one.data[i + 1] ?? 0) - (two.data[i + 1] ?? 0)) + Math.abs((one.data[i + 2] ?? 0) - (two.data[i + 2] ?? 0)) > 24) {
          count += 1;
          const px = (i / 4) % one.width;
          const py = Math.floor(i / 4 / one.width);
          x0 = Math.min(x0, px);
          y0 = Math.min(y0, py);
          x1 = Math.max(x1, px);
          y1 = Math.max(y1, py);
        }
      }
      return { count, box: count === 0 ? '' : `${String(x0)},${String(y0)} to ${String(x1)},${String(y1)}` };
    },
    { left: a.toString('base64'), right: b.toString('base64') },
  );
}

/** Antialiasing noise between two rasters of one page; the largest seen was 114 pixels in one 12x16 glyph. */
const NOISE_PIXELS = 200;

const SCREENS = [
  { name: 'landing', signedIn: false, after: async () => undefined },
  {
    name: 'sign-in sheet',
    signedIn: false,
    after: async (page: Page) => {
      await page.click('#ld-login');
      await page.waitForSelector('#auth:not(.hidden)');
      await page.waitForTimeout(500);
    },
  },
  { name: 'home', signedIn: true, after: async () => undefined },
] as const;

describe.skipIf(NOBEL_WEB === undefined)('UI-4: Arabfy’s page against nobel’s, the regions of spec 13.2 removed from nobel’s', () => {
  for (const language of ['ar', 'en'] as const) {
    for (const width of [1440, 390]) {
      for (const screen of SCREENS) {
        it(`${screen.name}, ${language}, ${String(width)}px`, async () => {
          const arabfy = await open(rig.origin, language, width, screen.signedIn, false);
          const theirs = await open(nobel?.origin ?? '', language, width, screen.signedIn, true);
          await screen.after(arabfy);
          await screen.after(theirs);

          const boxesA = await structure(arabfy);
          const boxesN = await structure(theirs);
          const firstDifference = boxesA.findIndex((box, i) => box.key !== boxesN[i]?.key || box.text !== boxesN[i]?.text || box.rect !== boxesN[i]?.rect);
          const shotA = await arabfy.screenshot({ fullPage: true });
          const shotN = await theirs.screenshot({ fullPage: true });
          const helper = await browser.newPage();
          const { count: differing, box } = await pixelsDiffering(helper, shotA, shotN);
          await helper.close();

          const slug = `${screen.name.replaceAll(' ', '-')}-${language}-${String(width)}`;
          if (differing > 0 || boxesA.length !== boxesN.length || firstDifference !== -1) {
            mkdirSync(DIFF_DIR, { recursive: true });
            writeFileSync(join(DIFF_DIR, `${slug}.arabfy.png`), shotA);
            writeFileSync(join(DIFF_DIR, `${slug}.nobel.png`), shotN);
          }
          expect({ boxes: boxesA.length, firstDifference: firstDifference === -1 ? undefined : [boxesA[firstDifference], boxesN[firstDifference]] }).toEqual({ boxes: boxesN.length, firstDifference: undefined });
          // Structure is compared exactly. Pixels get a noise floor: a handful of antialiased edge pixels (a glyph
          // over a blurred backdrop) differ from one raster to the next, and no more than that may.
          expect(differing, `pixels that differ (${box})`).toBeLessThanOrEqual(NOISE_PIXELS);
          await arabfy.context().close();
          await theirs.context().close();
        });
      }
    }
  }
});
