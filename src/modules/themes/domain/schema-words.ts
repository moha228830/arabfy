// A merchant-facing word in a theme's schema: one string, or { ar, en } with at least one language written.
import { z } from 'zod';

export const schemaWords = z.union([
  z.string().min(1),
  z.looseObject({ ar: z.string().optional(), en: z.string().optional() }).refine((v) => (v.ar ?? '') !== '' || (v.en ?? '') !== '', {
    message: 'needs a non-empty "ar" or "en"',
  }),
]);
