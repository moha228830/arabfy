// The editor reads a section's `{% schema %}` to draw its form (spec 13.4): the settings it may offer,
// the blocks it may hold, and a name in both languages. A schema that is missing or broken offers nothing.
import { describe, expect, it } from 'vitest';
import { parseSectionSchema, parseSettingsSchema } from '../../../src/modules/themes/domain/editor/schema.ts';
import { THEME } from './fixture.ts';

describe('parseSectionSchema', () => {
  it('reads the name, the settings and their types', () => {
    const schema = parseSectionSchema(THEME['sections/hero.liquid'] ?? '');
    expect(schema?.name).toEqual({ ar: 'البطل', en: 'Hero' });
    expect(schema?.settings.map((s) => [s.id, s.type])).toEqual([
      ['heading', 'text'], ['text', 'textarea'], ['image', 'image_picker'], ['dark', 'checkbox'], ['height', 'range'],
      ['align', 'select'], ['tint', 'color'], ['link', 'url'], ['count', 'number'],
    ]);
  });

  it('gives a plain-string label to both languages and keeps a two-language label as it is', () => {
    const schema = parseSectionSchema(THEME['sections/hero.liquid'] ?? '');
    expect(schema?.settings[0]?.label).toEqual({ ar: 'Heading', en: 'Heading' });
    expect(schema?.settings[1]?.label).toEqual({ ar: 'النص', en: 'Text' });
  });

  it('keeps range bounds, select options and defaults', () => {
    const settings = parseSectionSchema(THEME['sections/hero.liquid'] ?? '')?.settings ?? [];
    expect(settings.find((s) => s.id === 'height')).toMatchObject({ min: 10, max: 50, step: 5, default: 20 });
    expect(settings.find((s) => s.id === 'align')?.options?.map((o) => o.value)).toEqual(['start', 'end']);
  });

  it('reads blocks and the most a section may hold', () => {
    const schema = parseSectionSchema(THEME['sections/faq.liquid'] ?? '');
    expect(schema?.maxBlocks).toBe(3);
    expect(schema?.blocks.map((b) => b.type)).toEqual(['item']);
    expect(schema?.blocks[0]?.settings[0]?.id).toBe('q');
  });

  it('is undefined for a section with no schema or a broken one, and drops settings of a type it cannot draw', () => {
    expect(parseSectionSchema('no schema here')).toBeUndefined();
    expect(parseSectionSchema('{% schema %}{ not json {% endschema %}')).toBeUndefined();
    const odd = parseSectionSchema('{% schema %}{"name":"X","settings":[{"type":"header","content":"hi"},{"type":"text","id":"a","label":"A"},{"type":"text"}]}{% endschema %}');
    expect(odd?.settings.map((s) => s.id)).toEqual(['a']);
  });
});

describe('parseSettingsSchema', () => {
  it('reads the groups of theme-wide settings', () => {
    const groups = parseSettingsSchema(THEME['config/settings_schema.json'] ?? '');
    expect(groups.map((g) => g.name.en)).toEqual(['Colors', 'Logo', 'Fonts']);
    expect(groups[2]?.settings[0]?.options?.map((o) => o.value)).toEqual(['system', 'Tajawal']);
  });

  it('is empty for a file that is not a list of groups', () => {
    expect(parseSettingsSchema('{}')).toEqual([]);
    expect(parseSettingsSchema('nope')).toEqual([]);
  });
});
