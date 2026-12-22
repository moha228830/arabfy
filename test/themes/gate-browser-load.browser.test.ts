// R7 (gate under load): b7 in a real browser forgives a time limit lost to the clock (once, with more time), and
// still fails what is really broken. The pages are built here (a product page with an add-to-cart form and a script)
// so a page can be slow on purpose. Run in the `browser` service.
import { describe, expect, it } from 'vitest';
import type { BrowserFinding, BrowserRun } from '../../src/modules/themes/application/gate/types.ts';
import { createPlaywrightChecks } from '../../src/modules/themes/infra/gate/playwright-checks.ts';
import { createSemaphore } from '../../src/modules/themes/infra/gate/semaphore.ts';

const PREFIX = '/assets/v1/';

/** A product page whose form is `form`, with the cart link and the landmarks axe asks for. */
function productPage(form: string, script: string | undefined): BrowserRun {
  const html = `<!doctype html><html lang="en" dir="ltr"><head><meta charset="utf-8"><title>Product</title><meta name="viewport" content="width=device-width,initial-scale=1">${script === undefined ? '' : `<script src="${PREFIX}slow.js" defer></script>`}</head><body><main><h1>Product</h1>${form}<a href="/cart">Cart</a></main></body></html>`;
  return {
    assetPrefix: PREFIX,
    pages: [{ id: 'sample:product:en:0', dataset: 'sample', locale: 'en', template: 'product', path: '/products/x', html, purchasable: true }],
    files: script === undefined ? {} : { 'assets/slow.js': script },
    readBinary: () => Promise.resolve(undefined),
    signal: new AbortController().signal,
  };
}

const FORM = '<form action="/cart/add" method="post"><input type="hidden" name="id" value="1"><button type="submit">Add to cart</button></form>';
/** The page posts the form only after `ms`, as a theme that does work first would. */
const postsAfter = (ms: number): string => `document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); const f = e.target; setTimeout(() => f.submit(), ${String(ms)}); });`;
/** The page never posts. */
const NEVER = "document.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); });";

async function findings(run: BrowserRun, pageTimeoutMs: number): Promise<BrowserFinding[]> {
  const checks = createPlaywrightChecks({ widths: [390], pageTimeoutMs, semaphore: createSemaphore(1) });
  const outcome = await checks.run(run);
  if (!outcome.available) throw new Error(outcome.reason);
  return outcome.findings.filter((f) => f.code.startsWith('b7.'));
}
const codes = (list: readonly BrowserFinding[]): string[] => list.map((f) => f.code);

describe('b7 on a busy machine', () => {
  it('passes a page that is slow but valid: its form posts after 5 s while the first look allows 3 s, and the second look has 6', async () => {
    expect(codes(await findings(productPage(FORM, postsAfter(5000)), 3000))).toEqual([]);
  }, 60_000);

  it('passes a page that answers well inside the limit, with no second look needed', async () => {
    const started = performance.now();
    expect(codes(await findings(productPage(FORM, postsAfter(100)), 3000))).toEqual([]);
    expect(performance.now() - started).toBeLessThan(2900 + 4000);
  }, 60_000);

  it('still fails a page whose form never posts, after the second look', async () => {
    expect(codes(await findings(productPage(FORM, NEVER), 1500))).toEqual(['b7.add_to_cart_not_submitted']);
  }, 60_000);

  it('fails a page with no button at once, without spending a second look on it', async () => {
    const started = performance.now();
    const found = await findings(productPage('<form action="/cart/add" method="post"><input type="hidden" name="id" value="1"></form>', undefined), 20_000);
    expect(codes(found)).toEqual(['b7.add_to_cart_not_submitted']);
    expect(performance.now() - started).toBeLessThan(8000);
  }, 60_000);

  it('still fails a page that has no add-to-cart form', async () => {
    expect(codes(await findings(productPage('<p>no form</p>', undefined), 3000))).toEqual(['b7.add_to_cart_missing']);
  }, 60_000);
});
