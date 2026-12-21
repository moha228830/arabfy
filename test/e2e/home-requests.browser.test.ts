// M9 (audit 19): the page's first load asks for nothing the platform answers with a 404, and the old
// addresses its links point at (`/guide`, `/terms`, `/privacy`, `/refund`) lead somewhere real, and `/support` and `/pricing` answer a 404 page.
// Run in the `browser` service.
import { request } from 'node:http';
import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootArabfy, type Arabfy } from './boot.ts';

let arabfy: Arabfy;
let browser: Browser;
let page: Page;
const refused: string[] = [];

beforeAll(async () => {
  arabfy = await bootArabfy();
  browser = await chromium.launch();
  const context = await browser.newContext({ locale: 'ar', viewport: { width: 1280, height: 900 } });
  page = await context.newPage();
  page.on('response', (response) => {
    if (response.status() >= 400) refused.push(`${String(response.status())} ${new URL(response.url()).pathname}`);
  });
}, 240_000);

afterAll(async () => {
  await browser?.close();
  await arabfy?.close();
});

describe('the page’s first load', () => {
  it('asks for nothing that answers 404, signed out', async () => {
    await page.goto(`${arabfy.origin}/`, { waitUntil: 'networkidle' });
    expect(refused).toEqual([]);
  });
});

/** One request to the platform host, as a browser sends it (node cannot resolve `*.localhost`): the status and where it points. */
function answer(path: string): Promise<{ status: number; where: string }> {
  return new Promise((resolve, reject) => {
    const call = request({ host: '127.0.0.1', port: arabfy.port, path, headers: { host: `arabfy.localhost:${String(arabfy.port)}` } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode ?? 0, where: new URL(res.headers.location ?? '', arabfy.origin).pathname }));
    });
    call.on('error', reject);
    call.end();
  });
}

describe('the old addresses', () => {
  const MOVED: readonly (readonly [string, string])[] = [
    ['/terms', '/legal/terms'],
    ['/privacy', '/legal/privacy'],
    ['/refund', '/legal/refund'],
  ];
  for (const [from, to] of MOVED) {
    it(`${from} moves for good to ${to}`, async () => {
      expect(await answer(from)).toEqual({ status: 301, where: to });
    });
  }

  it('/guide is a page, and /support and /pricing are a 404 page rather than a move home', async () => {
    expect(await answer('/guide')).toEqual({ status: 200, where: '/' });
    for (const path of ['/support', '/pricing']) expect((await answer(path)).status, path).toBe(404);
  });
});
