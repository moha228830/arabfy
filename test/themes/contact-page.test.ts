// /pages/contact (audit): every store has the contact page (a default page made with the store, test/stores/default-pages.test.ts),
// it shows the theme's contact form, and the footer of each ready theme links to it, in both languages.
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedPage, seedStore, seedVersion } from './db-seed.ts';
import { startHarness, storeHost, type Harness } from './storefront-kit.ts';

const THEMES_ROOT = fileURLToPath(new URL('../../themes/', import.meta.url));

async function filesOf(theme: string): Promise<Record<string, string>> {
  const root = join(THEMES_ROOT, theme);
  const files: Record<string, string> = {};
  async function walk(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (/\.(liquid|json|css|js)$/u.test(entry.name)) files[relative(root, path).split(sep).join('/')] = await readFile(path, 'utf8');
    }
  }
  await walk(root);
  return files;
}

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => {
  await h.close();
});

describe.each(['base', 'restaurant', 'boutique'])('the %s theme', (theme) => {
  let host = '';
  beforeAll(async () => {
    const store = await seedStore(h.td, `contact-${theme}`, { currency: 'QAR' });
    await h.td.admin.query("UPDATE stores SET status = 'active' WHERE id = $1", [store.id]);
    await seedVersion(h.td, store.id, { final: 'published', files: await filesOf(theme) });
    await seedPage(h.td, store.id, { handle: 'contact', template: 'page.contact' });
    host = storeHost(store.subdomain);
  });

  it('shows the contact form on /pages/contact', async () => {
    for (const lang of ['', '?lang=en']) {
      const res = await h.get(host, `/pages/contact${lang}`);
      expect(res.statusCode, lang).toBe(200);
      expect(res.body, lang).toContain('data-form-type="contact"');
    }
  });

  it('links to it from the footer, in both languages', async () => {
    const ar = (await h.get(host, '/')).body;
    expect(/<footer[\s\S]*<\/footer>/u.exec(ar)?.[0]).toContain('<a href="/pages/contact">تواصل معنا</a>');
    const en = (await h.get(host, '/?lang=en')).body;
    expect(/<footer[\s\S]*<\/footer>/u.exec(en)?.[0]).toContain('<a href="/pages/contact?lang=en">Contact us</a>');
  });
});
