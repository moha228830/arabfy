// BLD-25 (spec 18.5): the engine that builds a theme is told what the catalog now carries, so a theme it writes shows
// the add-ons, the note, the brand, the specs, the pre-order notice and the quantity limits, and keeps the form fields
// the cart needs. Taught from the contract's own list of additions, so the facts cannot drift from what the renderer gives.
import { describe, expect, it } from 'vitest';
import { renderThemeFacts } from '../../src/modules/studio/infra/engine/facts.ts';
import { SKILLS } from '../../src/modules/studio/infra/engine/skills.ts';
import { CATALOG_RULE } from '../../src/modules/studio/infra/engine/skills/shared.ts';
import { THEME_CONTRACT_VIEW } from '../support/theme-contract.ts';
import { THEME_ROOT } from '../support/engine-input.ts';

const facts = renderThemeFacts({ themeRoot: THEME_ROOT, contract: THEME_CONTRACT_VIEW });
const skill = (name: string): string => SKILLS.find((s) => s.name === name)?.text ?? '';

/** What a product, a variant, a collection and a cart line carry since the contract's first addition. */
const NEW_FIELDS = [
  'product.brand', 'product.tags', 'product.addon_groups', 'product.has_addons', 'product.attributes', 'product.preorder',
  'product.preorder_expected_on', 'product.sold_by_weight', 'product.unit', 'product.quantity_step', 'product.min_quantity', 'product.max_quantity',
  'variant.image', 'variant.barcode', 'variant.weight', 'product.attribute.<key>',
  'collection.parent', 'collection.children', 'collection.filters',
  'item.addons', 'item.note', 'item.key',
] as const;

describe('BLD-25: the engine is taught the catalog', () => {
  it('names every field the renderer added to a product, a variant, a collection and a cart line', () => {
    for (const field of NEW_FIELDS) expect(facts, field).toContain(`\`${field}\``);
  });

  it('teaches the cart form: the add-on ids as addons[] and the note as note, and that the server prices them', () => {
    expect(facts).toContain('addons[]');
    expect(facts).toMatch(/`note`/u);
    expect(facts).toMatch(/السعر|يحسب/u);
  });

  it('teaches the filter in the address, filter.<key>, and the collection filters it comes from', () => {
    expect(facts).toContain('filter.<key>');
  });

  it('keeps the facts small enough to ride in every session', () => {
    expect(facts.length).toBeLessThan(9_000);
  });

  it('puts the rule in the build and the edit skill, written once, and keeps every skill short', () => {
    for (const name of ['build-theme', 'edit-theme']) {
      expect(skill(name), name).toContain(CATALOG_RULE);
      expect(skill(name), name).toMatch(/addon_groups/u);
      expect(skill(name), name).toMatch(/preorder/u);
    }
    for (const s of SKILLS) expect(s.text.length, s.name).toBeLessThan(8_000);
  });

  it('is the same words as the renderer\'s contract addition: the minor version is one, and the facts say so', () => {
    expect(facts).toMatch(/الإضافة 1|addition 1/u);
  });
});
