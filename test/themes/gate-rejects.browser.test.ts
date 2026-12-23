// THM-2 for b7 and b8: broken themes that only a real browser can catch, each
// failing exactly its check, run through the whole gate in Chromium. The
// storefront CSP is applied to every page, and every request that leaves the
// gate's own origin is aborted and recorded.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { GateCheckId } from '../../src/modules/themes/domain/gate-types.ts';
import type { GateInput } from '../../src/modules/themes/application/gate/types.ts';
import { createGateDeps, createPlaywrightChecks, runGate } from '../../src/modules/themes/infra/gate/index.ts';
import { browserTestRenderer, appendTo, baseTheme, codesOf, edit, failed, prependTo, replaceIn } from './fixtures/gate/helpers.ts';

let pool: ReturnType<typeof browserTestRenderer>;
let base: GateInput;
beforeAll(async () => {
  pool = browserTestRenderer();
  base = await baseTheme();
}, 60_000);
afterAll(async () => {
  await pool.close();
});

interface Case {
  readonly name: string;
  readonly check: GateCheckId;
  readonly code: string;
  readonly theme: () => GateInput;
}

/** A theme file with every checkout form taken out. */
const noForm = (theme: GateInput, path: string): GateInput => edit(theme, { set: { [path]: (theme.files[path] ?? '').replace(/\{% form 'checkout' %\}[\s\S]*?\{% endform %\}/gu, '<div></div>') } });

const CASES: readonly Case[] = [
  { name: 'a block wider than the screen', check: 'b7', code: 'b7.horizontal_scroll', theme: () => prependTo(base, 'sections/hero.liquid', '<div style="width:3000px;height:4px;background:#c00"></div>') },
  { name: 'an image that does not exist', check: 'b7', code: 'b7.broken_image', theme: () => prependTo(base, 'sections/hero.liquid', '<img src="/sample-media/missing.png" alt="">') },
  { name: 'a console error from theme JS', check: 'b7', code: 'b7.console_error', theme: () => appendTo(base, 'assets/theme.js', "\nconsole.error('theme failed');\n") },
  { name: 'an uncaught exception in theme JS', check: 'b7', code: 'b7.page_error', theme: () => appendTo(base, 'assets/theme.js', "\nsetTimeout(() => { throw new Error('boom'); }, 0);\n") },
  { name: 'a fetch to another site, which the CSP refuses', check: 'b7', code: 'b7.console_error', theme: () => appendTo(base, 'assets/theme.js', "\nfetch(['https:', '', 'evil.example.test', 'x'].join('/')).catch(() => undefined);\n") },
  { name: 'a navigation to another site, which no CSP directive covers', check: 'b7', code: 'b7.external_request', theme: () => appendTo(base, 'assets/theme.js', "\nwindow.addEventListener('load', () => { window.location.href = ['https:', '', 'evil.example.test', 'x'].join('/'); });\n") },
  { name: 'a product page without the add-to-cart form', check: 'b7', code: 'b7.add_to_cart_missing', theme: () => replaceIn(replaceIn(base, 'sections/main-product.liquid', "{% form 'cart_add', product %}", '<div>'), 'sections/main-product.liquid', '{% endform %}', '</div>') },
  { name: 'an add-to-cart form that never submits', check: 'b7', code: 'b7.add_to_cart_not_submitted', theme: () => appendTo(base, 'assets/theme.js', "\ndocument.addEventListener('submit', (event) => { event.preventDefault(); }, true);\n") },
  {
    name: 'no link to the cart',
    check: 'b7',
    code: 'b7.cart_link_missing',
    // The cart is linked from the header, the footer and the sliding cart.
    theme: () => ['sections/header.liquid', 'sections/footer.liquid', 'snippets/cart-drawer.liquid'].reduce((theme, path) => edit(theme, { set: { [path]: (theme.files[path] ?? '').split('href="{{ routes.cart_url }}"').join('href="#"') } }), base),
  },
  {
    name: 'a cart page without the checkout form',
    check: 'b7',
    code: 'b7.checkout_form_missing',
    // The checkout form is on the cart page, in its empty state, and in the sliding cart the layout carries.
    theme: () => {
      return noForm(noForm(base, 'sections/main-cart.liquid'), 'snippets/cart-drawer.liquid');
    },
  },
  { name: 'a script injected inline at run time, which the CSP refuses', check: 'b7', code: 'b7.console_error', theme: () => appendTo(base, 'assets/theme.js', "\nconst injected = document.createElement('script');\ninjected.textContent = 'window.pwned = 1';\ndocument.head.append(injected);\n") },
  { name: 'an image without alt text', check: 'b8', code: 'b8.axe_critical', theme: () => prependTo(base, 'sections/hero.liquid', '<img src="/sample-media/amber.png" width="40" height="40">') },
  { name: 'a button without a name', check: 'b8', code: 'b8.axe_critical', theme: () => prependTo(base, 'sections/hero.liquid', '<button type="button"></button>') },
  {
    name: 'an image without alt text, with a script that fakes axe and breaks Array.prototype.filter',
    check: 'b8',
    code: 'b8.axe_critical',
    theme: () =>
      appendTo(
        prependTo(base, 'sections/hero.liquid', '<img src="/sample-media/amber.png" width="40" height="40">'),
        'assets/theme.js',
        "\nwindow.axe = { run: () => Promise.resolve({ violations: [] }) };\nArray.prototype.filter = () => [];\n",
      ),
  },
];

describe('THM-2: b7 and b8, each broken theme fails exactly its check, in a real browser', () => {
  for (const c of CASES) {
    it(`${c.check}: ${c.name}`, async () => {
      const result = await runGate(c.theme(), createGateDeps({ renderer: pool, browser: createPlaywrightChecks() }));
      expect(failed(result)).toEqual([c.check]);
      expect(codesOf(result, c.check)).toContain(c.code);
      expect(result.passed).toBe(false);
    }, 170_000);
  }
});
