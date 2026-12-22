// The door's request bodies as schemas (zod), mirroring the wire types of
// domain/tools.ts. Strict: a field nobody defined is a refusal, because the door
// takes only what the client sends. Messages built from these never repeat the
// value that was wrong.
import { z } from 'zod';
import { IMAGE_SHAPES, MAX_IMAGES_PER_CALL } from '../application/tools/index.ts';
import type { CheckThemeRequest, GenerateImagesRequest, LookAtPagesRequest } from '../application/tools/index.ts';

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.avif'];
/** Far more files than a theme may have: the use case judges the real limit; this only bounds the parse. */
const MAX_FILES_PARSED = 2000;
const MAX_PROMPT_CHARS = 4096;

function underAssets(path: string): boolean {
  if (!path.startsWith('assets/') || path.includes('\\')) return false;
  for (const char of path) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return false;
  }
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return IMAGE_EXTENSIONS.some((extension) => path.toLowerCase().endsWith(extension));
}

const fileSchema = z.strictObject({
  path: z.string().min(1).max(512),
  encoding: z.enum(['utf8', 'base64']),
  content: z.string(),
});

export const checkThemeSchema = z.strictObject({ files: z.array(fileSchema).max(MAX_FILES_PARSED) });

const imageSchema = z.strictObject({
  prompt: z.string().trim().min(1).max(MAX_PROMPT_CHARS),
  out: z.string().max(256).refine(underAssets, { message: 'out' }),
  shape: z.enum(IMAGE_SHAPES).default('square'),
});

export const generateImagesSchema = z.strictObject({
  images: z
    .array(imageSchema)
    .min(1)
    .max(MAX_IMAGES_PER_CALL)
    .refine((images) => new Set(images.map((image) => image.out.toLowerCase())).size === images.length, { message: 'out' }),
});

export const readStoreSchema = z.strictObject({});

export type ParsedBody<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

function refusal(error: z.ZodError): string {
  const where = error.issues.slice(0, 5).map((issue) => `${issue.path.length === 0 ? 'body' : issue.path.join('.')}: ${issue.code}`);
  return `The request body is not valid (${where.join('; ')}).`;
}

export function parseCheckTheme(body: unknown): ParsedBody<CheckThemeRequest> {
  const parsed = checkThemeSchema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: refusal(parsed.error) };
}

export function parseGenerateImages(body: unknown): ParsedBody<GenerateImagesRequest> {
  const parsed = generateImagesSchema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: refusal(parsed.error) };
}

export function parseReadStore(body: unknown): ParsedBody<Record<string, never>> {
  const parsed = readStoreSchema.safeParse(body ?? {});
  return parsed.success ? { ok: true, value: {} } : { ok: false, message: refusal(parsed.error) };
}

/** The same body as check_theme: the workshop's files. */
export function parseLookAtPages(body: unknown): ParsedBody<LookAtPagesRequest> {
  const parsed = checkThemeSchema.safeParse(body);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, message: refusal(parsed.error) };
}
