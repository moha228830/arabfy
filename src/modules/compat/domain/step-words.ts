// What the merchant reads of the AI's work. The engine reports tools by their own names
// (`bash`, `mcp__arabfy__read_store`, `skill`...) and its calls with their commands and paths;
// none of that is for a merchant. Every step is told here, once, in a sentence of the page's
// language, from the KIND of tool it was. A tool this table does not know is told in general words.

export type Language = 'ar' | 'en';

type StepKind = 'store' | 'images' | 'check' | 'edit' | 'products' | 'collections' | 'content' | 'upload' | 'look' | 'review' | 'other';

const SENTENCES: Readonly<Record<StepKind, Readonly<Record<Language, string>>>> = {
  store: { ar: 'يقرأ بيانات متجرك', en: 'Reading your store data' },
  images: { ar: 'يولّد الصور', en: 'Generating images' },
  check: { ar: 'يفحص التصميم', en: 'Checking the design' },
  edit: { ar: 'يعدّل التصميم', en: 'Editing the design' },
  products: { ar: 'يضيف منتجات تجريبية كمسودّات', en: 'Adding sample products as drafts' },
  collections: { ar: 'يرتّب التصنيفات', en: 'Organising the collections' },
  content: { ar: 'يجهّز محتوى المتجر', en: 'Preparing your store content' },
  upload: { ar: 'يقرأ ملفّك المرفق', en: 'Reading your attached file' },
  look: { ar: 'يراجع شكل الصفحة', en: "Reviewing the page's look" },
  review: { ar: 'يراجع التصميم', en: 'Reviewing the design' },
  other: { ar: 'يعمل على متجرك', en: 'Working on your store' },
};

/** The `tool` field the page reads: its own test for «this step changed the site» looks for `write`. */
const PAGE_TOOL: Readonly<Record<StepKind, string>> = {
  store: 'store', images: 'images', check: 'check', edit: 'write', products: 'products', collections: 'collections',
  content: 'content', upload: 'upload', look: 'look', review: 'review', other: 'work',
};

const PLATFORM_TOOLS: Readonly<Record<string, StepKind>> = {
  read_store: 'store',
  generate_images: 'images',
  check_theme: 'check',
  upsert_products: 'products',
  upsert_collections: 'collections',
  define_content_type: 'content',
  upsert_entries: 'content',
  upsert_pages: 'content',
  read_upload: 'upload',
  look_at_pages: 'look',
};

const EDITING = /^(write|edit|multi_?edit|create|str_?replace|apply_?patch|replace|notebook_?edit)/u;
const REVIEWING = /^(read|grep|glob|ls|list|find|search|view|cat|skill|todo)/u;

/** `mcp__arabfy__read_store` is `read_store`; a name without the prefix is itself. */
function bareName(raw: string): string {
  const name = raw.trim().toLowerCase();
  const at = name.lastIndexOf('__');
  return at === -1 ? name : name.slice(at + 2);
}

function kindOf(raw: string): StepKind {
  const name = bareName(raw);
  const platform = PLATFORM_TOOLS[name];
  if (platform !== undefined) return platform;
  if (EDITING.test(name)) return 'edit';
  if (REVIEWING.test(name)) return 'review';
  return 'other';
}

export interface Step {
  /** The sentence the merchant reads. */
  readonly text: string;
  /** What goes in the row's `tool` field: a word of ours, never the engine's name. */
  readonly tool: string;
}

export function stepFor(rawTool: string, language: Language): Step {
  const kind = kindOf(rawTool);
  return { text: SENTENCES[kind][language], tool: PAGE_TOOL[kind] };
}

/** A file the engine wrote: the merchant is told the design is being edited, never which file. */
export const fileStep = (language: Language): Step => stepFor('write', language);

const ARABIC_LETTER = /[؀-ۿ]/u;

/** The merchant's language, from what they wrote: Arabic when it starts in Arabic script, English otherwise. */
export function languageOfRequest(request: string): Language {
  const first = /[\p{L}]/u.exec(request.trim())?.[0];
  return first !== undefined && ARABIC_LETTER.test(first) ? 'ar' : 'en';
}

/** A line that is an engine's call written out: its tool, a command, a path. */
const COMMAND_LINE = /^\s*(?:bash|sh|grep|glob|skill|read|write|edit|multi_?edit|ls|find|task|todo\w*)\s+-\s|mcp__|\/work\b|\/tmp\/|\b(?:bash|sh|cd|rm|cat|grep|find|ls|npm|npx|node|curl)\s+[-./~]/u;

/** What the AI said, without any line that is a command, a path or a tool id; undefined when nothing is left. */
export function safeSpeech(text: string): string | undefined {
  const kept = text.split('\n').filter((line) => !COMMAND_LINE.test(line));
  const left = kept.join('\n').trim();
  return left === '' ? undefined : left;
}
