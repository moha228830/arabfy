// What a person reads for each refusal of the policies module (spec 15, 17).
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const POLICIES_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'policies.body_too_long': 'نص السياسة أطول من الحد المسموح (20000 حرف)',
  },
  en: {
    'policies.body_too_long': 'The policy text is longer than allowed (20000 characters)',
  },
};
