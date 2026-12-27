// What the theme editor's routes answer (spec 13.4, 11.4.1), checked before any screen sees it.
import './zod-setup.ts';
import { z } from 'zod';

export const Words = z.object({ ar: z.string(), en: z.string() });
export type Words = z.infer<typeof Words>;

export const SETTING_TYPES = ['text', 'textarea', 'richtext', 'number', 'range', 'checkbox', 'select', 'color', 'image_picker', 'url', 'product', 'collection', 'content_type'] as const;

export const Setting = z.object({
  id: z.string(),
  type: z.enum(SETTING_TYPES),
  label: Words,
  info: Words.optional(),
  default: z.unknown().optional(),
  options: z.array(z.object({ value: z.string(), label: Words })).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().optional(),
  unit: z.string().optional(),
});
export type Setting = z.infer<typeof Setting>;

const Values = z.record(z.string(), z.unknown());
export type Values = z.infer<typeof Values>;

export const Block = z.object({ id: z.string(), type: z.string(), settings: Values });
export type Block = z.infer<typeof Block>;

export const Section = z.object({ id: z.string(), type: z.string(), name: Words, disabled: z.boolean(), core: z.boolean(), settings: Values, blocks: z.array(Block) });
export type Section = z.infer<typeof Section>;

export const BlockType = z.object({ type: z.string(), name: Words, settings: z.array(Setting) });
export const SectionType = z.object({ type: z.string(), name: Words, settings: z.array(Setting), blocks: z.array(BlockType), maxBlocks: z.number().optional(), addable: z.boolean() });
export type SectionType = z.infer<typeof SectionType>;

export const EditorState = z.object({
  base: z.object({ versionId: z.string(), kind: z.enum(['working', 'published']), publishedId: z.string().nullable() }),
  locked: z.boolean(),
  canSave: z.boolean(),
  view: z.object({
    pages: z.array(z.object({ template: z.string(), sections: z.array(Section) })),
    fixed: z.array(Section),
    sectionTypes: z.array(SectionType),
    theme: z.object({ groups: z.array(z.object({ name: Words, settings: z.array(Setting) })), values: Values }),
  }),
});
export type EditorState = z.infer<typeof EditorState>;

export const Staged = z.object({ path: z.string(), name: z.string(), width: z.number(), height: z.number(), bytes: z.number() });
export type Staged = z.infer<typeof Staged>;

export const Problem = z.object({ code: z.string(), file: z.string().nullable().optional(), message: Words });
export type Problem = z.infer<typeof Problem>;

export const Saved = z.object({ versionId: z.string(), status: z.enum(['passed', 'failed']), problems: z.array(Problem) });
export type Saved = z.infer<typeof Saved>;

export const PreviewAddress = z.object({ origin: z.string(), expiresAt: z.string() });
export const Approved = z.object({ products: z.number(), pages: z.number(), failed: z.number() });
export const Published = z.object({ versionId: z.string(), approved: Approved });
export type Published = z.infer<typeof Published>;

/** One version of the store: how it came to be as facts (the panel words them), and which one is live or the working draft. */
export const HistoryItem = z.object({
  id: z.string(),
  status: z.enum(['draft', 'passed', 'failed', 'published', 'superseded']),
  createdAt: z.string(),
  source: z.enum(['ai', 'editor', 'code', 'starter', 'restore']),
  actorKind: z.enum(['owner', 'staff', 'ai_job', 'platform_admin', 'app', 'system', 'api_key']),
  mine: z.boolean(),
  actorLabel: z.string().nullable(),
  summary: z.string().nullable(),
  working: z.boolean(),
  live: z.boolean(),
});
export type HistoryItem = z.infer<typeof HistoryItem>;
export const History = z.object({ timeZone: z.string(), items: z.array(HistoryItem) });
export type History = z.infer<typeof History>;

const SectionRef = z.object({ template: z.string(), id: z.string(), type: z.string(), name: Words });
const SettingRef = z.object({ scope: z.enum(['theme', 'section']), section: Words.optional(), label: Words });
export const Changes = z.object({
  versionId: z.string().nullable(),
  summary: z.object({
    changed: z.boolean(),
    sections: z.object({ added: z.array(SectionRef), removed: z.array(SectionRef), reordered: z.array(z.object({ template: z.string(), sections: z.array(SectionRef) })), hidden: z.array(SectionRef), shown: z.array(SectionRef) }),
    settings: z.object({ count: z.number(), names: z.array(SettingRef) }),
    images: z.object({ added: z.array(z.string()), changed: z.array(z.string()), removed: z.array(z.string()) }),
  }),
  suggested: z.object({
    products: z.array(z.object({ id: z.string(), titleAr: z.string(), titleEn: z.string() })),
    pages: z.array(z.object({ handle: z.string(), titleAr: z.string(), titleEn: z.string() })),
  }),
});
export type Changes = z.infer<typeof Changes>;
export type SectionRef = z.infer<typeof SectionRef>;
export type SettingRef = z.infer<typeof SettingRef>;
