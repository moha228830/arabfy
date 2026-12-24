// What the gate measures inside a loaded page (spec §11.5 b7, b8): sideways
// scroll, broken images, the cart link and the forms, then axe-core. Probe
// functions run in the page; what they return is checked here, not trusted.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import type { BrowserContext, Page } from 'playwright';
import { z } from 'zod';

const metrics = z.object({
  scrollWidth: z.number(),
  clientWidth: z.number(),
  brokenImages: z.array(z.string()),
  cartLink: z.boolean(),
  checkoutForm: z.boolean(),
  addToCartForms: z.number(),
});
export type PageMetrics = z.infer<typeof metrics>;

/** The engine's mark on an add-to-cart form: the handle of the product it adds (render/tags-block.ts). */
export const FORM_PRODUCT = 'data-product-handle';

/**
 * Loads every lazy image, waits for each to settle, then reads the page's shape. `handle` is the product the page is
 * of: an add-to-cart form that names another product (a card of «you may also like») is not the page's own.
 */
export async function readMetrics(page: Page, handle: string | undefined): Promise<PageMetrics> {
  const raw = await page.evaluate(async ({ own, mark }) => {
    const images = Array.from(document.images);
    for (const image of images) image.loading = 'eager';
    await Promise.all(
      images.map(
        (image) =>
          new Promise<void>((resolve) => {
            if (image.complete) {
              resolve();
              return;
            }
            image.addEventListener('load', () => resolve(), { once: true });
            image.addEventListener('error', () => resolve(), { once: true });
            setTimeout(resolve, 4000);
          }),
      ),
    );
    const posting = { checkout: 0, cart: 0 };
    const probe = document.createElement('a');
    for (const form of Array.from(document.forms)) {
      probe.href = form.getAttribute('action') ?? '';
      if (probe.pathname === '/checkout') posting.checkout += 1;
      const named = form.getAttribute(mark);
      if (probe.pathname === '/cart/add' && (named === null || own === null || named === own)) posting.cart += 1;
    }
    const root = document.documentElement;
    return {
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      brokenImages: images.filter((image) => image.complete && image.naturalWidth === 0).map((image) => image.currentSrc || image.src || '(no src)'),
      cartLink: Array.from(document.links).some((a) => a.pathname === '/cart'),
      checkoutForm: posting.checkout > 0,
      addToCartForms: posting.cart,
    };
  }, { own: handle ?? null, mark: FORM_PRODUCT });
  return metrics.parse(raw);
}

const violations = z.array(z.object({ id: z.string(), impact: z.string().nullable(), help: z.string(), nodes: z.number() }));

// disposable-cache: the text of axe-core read from the installed package; read again on a miss
let axeSource: Promise<string> | undefined;
function readAxe(): Promise<string> {
  axeSource ??= readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
  return axeSource;
}

/**
 * axe-core's critical violations on the page as it is now.
 *
 * The theme's CSP stays exactly as served (`script-src 'self'`): axe is not
 * added with a script tag, which the policy would refuse and which would tempt
 * a relaxed policy for the gate. It is evaluated through the DevTools protocol
 * in an isolated world: code the protocol runs is not subject to the page's
 * CSP, it sees the same DOM, and it has its own JavaScript globals, so a
 * theme that replaces `Array.prototype`, `JSON` or `window.axe` cannot change
 * what axe reports.
 */
export async function criticalViolations(context: BrowserContext, page: Page): Promise<{ id: string; help: string; nodes: number }[]> {
  const cdp = await context.newCDPSession(page);
  try {
    const { frameTree } = await cdp.send('Page.getFrameTree');
    const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'arabfy-gate-axe' });
    const loaded = await cdp.send('Runtime.evaluate', { expression: await readAxe(), contextId: executionContextId });
    if (loaded.exceptionDetails !== undefined) throw new Error(`axe did not load: ${loaded.exceptionDetails.text}`);
    const ran = await cdp.send('Runtime.evaluate', {
      expression:
        "axe.run(document, { resultTypes: ['violations'] }).then((r) => JSON.stringify(r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length }))))",
      contextId: executionContextId,
      awaitPromise: true,
      returnByValue: true,
    });
    if (ran.exceptionDetails !== undefined) throw new Error(`axe failed: ${ran.exceptionDetails.text}`);
    const parsed = violations.parse(JSON.parse(z.string().parse(ran.result.value)));
    return parsed.filter((v) => v.impact === 'critical').map(({ id, help, nodes }) => ({ id, help, nodes }));
  } finally {
    await cdp.detach().catch(() => undefined);
  }
}
