// The tool door's request shapes as runtime schemas, for tests that must read a
// request off the wire without casting it. They mirror the types of
// src/modules/studio/domain/tools.ts, so a drift fails at the parse.
import { z } from 'zod';
import type { CheckThemeRequest, GenerateImagesRequest } from '../../src/modules/studio/domain/tools.ts';

const checkSchema = z.object({
  files: z.array(z.object({ path: z.string(), encoding: z.enum(['utf8', 'base64']), content: z.string() })),
});

const generateSchema = z.object({
  images: z.array(z.object({ prompt: z.string(), out: z.string(), shape: z.enum(['square', 'portrait', 'landscape', 'wide']) })),
});

export const asCheckRequest = (value: unknown): CheckThemeRequest => checkSchema.parse(value);
export const asGenerateRequest = (value: unknown): GenerateImagesRequest => generateSchema.parse(value);
