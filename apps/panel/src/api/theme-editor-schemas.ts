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
export const Published = z.object({ versionId: z.string() });
