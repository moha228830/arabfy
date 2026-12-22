// EDT-14: a build on a store with no products suggests some, as drafts the merchant can publish or delete.
// What the AI is told is data the platform writes (the skill and the facts); what it may do is the tools'
// own rule (drafts only, never delete, never touch what the merchant made: tools-authz.test.ts).
import { describe, expect, it } from 'vitest';
import { SKILLS } from '../../src/modules/studio/infra/engine/skills.ts';
import { renderThemeFacts } from '../../src/modules/studio/infra/engine/facts.ts';
import { THEME_CONTRACT_VIEW } from '../support/theme-contract.ts';
import { THEME_ROOT } from '../support/engine-input.ts';

const skill = (name: string): string => SKILLS.find((one) => one.name === name)?.text ?? '';

describe('a build on a store with no products', () => {
  const build = skill('build-theme');

  it('is told to read the store first and to add a few suggested products when it holds none', () => {
    expect(build).toContain('read_store');
    expect(build).toContain('totalProducts');
    expect(build).toContain('upsert_products');
    expect(build).toMatch(/مقترح/);
  });

  it('is told they are drafts: never published, never deleted, never over what the merchant made', () => {
    expect(build).toMatch(/مسودّات|مسودات/);
    expect(build).toMatch(/لا تنشر/);
    expect(build).toMatch(/لا تحذف|لا تعدّل منتجًا/);
  });

  it('is told to give each one both languages and a price in minor units', () => {
    expect(build).toMatch(/titleAr/);
    expect(build).toMatch(/priceMinor/);
  });

  it('is told to say so to the merchant at the end, so the drafts are not a surprise', () => {
    expect(build).toMatch(/أخبر التاجر/);
  });

  it('knows the tool by the name the model sees, in the facts every session carries', () => {
    const facts = renderThemeFacts({ themeRoot: THEME_ROOT, contract: THEME_CONTRACT_VIEW });
    expect(facts).toContain('mcp__arabfy__upsert_products');
    expect(facts.length).toBeLessThan(9_000);
  });

  it('is told to give each suggested product a picture through product_images, from the ids upsert_products returned', () => {
    expect(build).toContain('product_images');
    expect(build).toContain('productId');
    expect(build).toMatch(/حد صور المهمة/);
    expect(build).toMatch(/بالإنجليزية/);
  });

  it('says in the facts that it only decorates the AI\'s own drafts', () => {
    const facts = renderThemeFacts({ themeRoot: THEME_ROOT, contract: THEME_CONTRACT_VIEW });
    expect(facts).toContain('mcp__arabfy__product_images');
    expect(facts).toMatch(/لا يقبل منتجًا غير منتجاتك/);
  });

  it('DSN-10: an edit that changes the theme is told the same rule, from the same text, as a build (the old rule left edits alone, and an edit on an empty store added nothing)', () => {
    expect(skill('edit-theme')).toContain('totalProducts');
    expect(skill('edit-theme')).toContain('product_images');
    expect(skill('repair-theme')).not.toContain('totalProducts');
  });
});
