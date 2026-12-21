// A small theme as the editor sees it: text files only, as `ThemeSource`. Shared by the editor's tests.
import type { ThemeSource } from '../../../src/modules/themes/domain/render-types.ts';

const HERO = `<h1>{{ section.settings.heading }}</h1>
{% schema %}
{
  "name": { "ar": "البطل", "en": "Hero" },
  "settings": [
    { "type": "text", "id": "heading", "label": "Heading", "default": "Hello" },
    { "type": "textarea", "id": "text", "label": { "ar": "النص", "en": "Text" } },
    { "type": "image_picker", "id": "image", "label": "Image" },
    { "type": "checkbox", "id": "dark", "label": "Dark", "default": false },
    { "type": "range", "id": "height", "label": "Height", "min": 10, "max": 50, "step": 5, "default": 20 },
    { "type": "select", "id": "align", "label": "Align", "options": [{ "value": "start", "label": "Start" }, { "value": "end", "label": "End" }], "default": "start" },
    { "type": "color", "id": "tint", "label": "Tint", "default": "#ffffff" },
    { "type": "url", "id": "link", "label": "Link" },
    { "type": "number", "id": "count", "label": "Count", "default": 3 }
  ]
}
{% endschema %}`;

const FAQ = `{% for b in section.blocks %}{{ b.settings.q }}{% endfor %}
{% schema %}
{
  "name": "FAQ",
  "max_blocks": 3,
  "settings": [{ "type": "text", "id": "title", "label": "Title" }],
  "blocks": [{ "type": "item", "name": "Question", "settings": [{ "type": "text", "id": "q", "label": "Question" }] }]
}
{% endschema %}`;

const MAIN_PRODUCT = `main{% schema %}{ "name": "Product", "settings": [] }{% endschema %}`;
const HEADER = `header{% schema %}{ "name": "Header", "settings": [{ "type": "text", "id": "tagline", "label": "Tagline" }] }{% endschema %}`;
const NO_SCHEMA = 'plain section without a schema';

export const THEME: ThemeSource = {
  'layout/theme.liquid': '{{ content_for_header }}{{ content_for_layout }}',
  'sections/hero.liquid': HERO,
  'sections/faq.liquid': FAQ,
  'sections/main-product.liquid': MAIN_PRODUCT,
  'sections/header.liquid': HEADER,
  'sections/plain.liquid': NO_SCHEMA,
  'templates/index.json': JSON.stringify({
    sections: {
      hero: { type: 'hero', settings: { heading: 'Welcome' } },
      faq: { type: 'faq', settings: {}, blocks: { q1: { type: 'item', settings: { q: 'One?' } } }, block_order: ['q1'] },
      extra: { type: 'hero', settings: {}, disabled: true },
    },
    order: ['hero', 'faq', 'extra'],
  }),
  'templates/product.json': JSON.stringify({ sections: { main: { type: 'main-product', settings: {} } }, order: ['main'] }),
  'templates/404.json': JSON.stringify({ sections: {}, order: [] }),
  'config/settings_schema.json': JSON.stringify([
    { name: 'Colors', settings: [{ type: 'color', id: 'color_primary', label: 'Primary', default: '#5b2a3c' }] },
    { name: 'Logo', settings: [{ type: 'image_picker', id: 'logo', label: 'Logo' }] },
    { name: 'Fonts', settings: [{ type: 'select', id: 'font_ar', label: 'Arabic font', options: [{ value: 'system', label: 'Device' }, { value: 'Tajawal', label: 'Tajawal' }], default: 'system' }] },
  ]),
  'config/settings_data.json': JSON.stringify({ current: { color_primary: '#111111', sections: { header: { settings: { tagline: 'Hi' } } } } }),
  'locales/ar.json': '{}',
  'locales/en.json': '{}',
};

/** An object read back from JSON, or a failure naming what was not one. */
export function rec(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('expected an object');
  return Object.fromEntries(Object.entries(value));
}
