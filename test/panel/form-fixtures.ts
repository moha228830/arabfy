// A form description as GET .../content/types/:handle/form sends it, for every widget the panel draws.
import type { FormDescription, FormField } from '../../apps/panel/src/api/schemas.ts';

const TEXT = { maxLength: 500, bilingual: true };
const URL_RULE = { maxLength: 2000, schemes: ['http', 'https'] };

const field = (key: string, type: FormField['type'], widget: FormField['widget'], extra: Partial<FormField> = {}): FormField => ({
  key,
  type,
  widget,
  label: { ar: `حقل ${key}`, en: `Field ${key}` },
  required: false,
  validation: {},
  ...extra,
});

export const BRANCH_FORM: FormDescription = {
  handle: 'branch',
  name: { ar: 'فرع', en: 'Branch' },
  fields: [
    field('city', 'text', 'text', { required: true, validation: TEXT }),
    field('about', 'rich_text', 'rich_text', { validation: { maxLength: 20_000, bilingual: true } }),
    field('rooms', 'number', 'number'),
    field('fee', 'money', 'money', { validation: { pattern: '^[0-9]{1,18}$' } }),
    field('open', 'boolean', 'checkbox'),
    field('since', 'date', 'date', { validation: { pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' } }),
    field('site', 'url', 'url', { validation: URL_RULE }),
    field('photo', 'image', 'image', { validation: URL_RULE }),
    field('star', 'product_ref', 'product_picker', { validation: { refersTo: 'product' } }),
    field('shelf', 'collection_ref', 'collection_picker', { validation: { refersTo: 'collection' } }),
    field('twin', 'entry_ref', 'entry_picker', { validation: { refersTo: 'entry', refType: 'branch' } }),
    field('phones', 'list', 'list', { validation: { maxItems: 3 }, item: { type: 'text', widget: 'text', validation: TEXT } }),
  ],
};

export const UUID = '0193b1de-aaaa-7bbb-8ccc-0123456789ab';
