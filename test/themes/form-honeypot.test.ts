// The contact and newsletter forms carry the decoy field the content module
// checks (spec 9.5, CNT-4), written by the engine's `{% form %}` tag so that every
// theme has the protection, whatever its author remembered. A person never sees
// the field and never reaches it from the keyboard; a program that fills every
// input does.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HONEYPOT_FIELD } from '../../src/modules/content/index.ts';
import { createRenderPool, type RenderPool } from '../../src/modules/themes/infra/render/index.ts';
import { renderRequest, themeFiles } from '../support/fake-storefront.ts';

const FAKE = new URL('../support/fake-storefront.ts', import.meta.url);

let pool: RenderPool;
beforeAll(async () => {
  pool = createRenderPool({ size: 1, dataModule: FAKE });
  await pool.ready();
});
afterAll(async () => {
  await pool.close();
});

async function formHtml(type: string): Promise<string> {
  const files = themeFiles({
    'templates/index.json': JSON.stringify({ sections: { main: { type: 'main', settings: {} } }, order: ['main'] }),
    'sections/main.liquid': `{% form '${type}' %}<input name="email">{% endform %}{% schema %}{"name":"S","settings":[]}{% endschema %}`,
  });
  const result = await pool.render(renderRequest(files, {}));
  if (!result.ok) throw new Error(`render failed: ${JSON.stringify(result.failure)}`);
  return result.html;
}

const decoyInputs = (html: string): string[] => html.match(/<input[^>]*name="website_url"[^>]*>/gu) ?? [];

describe('the decoy field', () => {
  it('is the field the content module checks', () => {
    expect(HONEYPOT_FIELD).toBe('website_url');
  });

  it.each(['contact', 'newsletter'])('is in every %s form, once, empty, out of the keyboard and the reader, and out of sight', async (type) => {
    const html = await formHtml(type);
    const inputs = decoyInputs(html);
    expect(inputs).toHaveLength(1);
    const input = inputs[0] ?? '';
    expect(input).toContain('type="text"');
    expect(input).toContain('value=""');
    expect(input).toContain('tabindex="-1"');
    expect(input).toContain('autocomplete="off"');
    // Hidden from a reader and from a person, but not `type="hidden"` (a program skips those) and not `display:none` (a program skips those too).
    expect(html).toMatch(/<div[^>]*aria-hidden="true"[^>]*style="[^"]*overflow:hidden[^"]*"[^>]*>\s*<input[^>]*name="website_url"/u);
    expect(html).not.toMatch(/<input[^>]*type="hidden"[^>]*name="website_url"/u);
    // Inside the form, before what the theme wrote: a form that is cut short still carries it.
    expect(html.indexOf('website_url')).toBeGreaterThan(html.indexOf('<form'));
    expect(html.indexOf('website_url')).toBeLessThan(html.indexOf('</form>'));
  });

  it.each(['cart_add', 'cart_update', 'checkout'])('is not in a %s form: it belongs to the forms the content module takes', async (type) => {
    expect(decoyInputs(await formHtml(type))).toHaveLength(0);
  });
});
