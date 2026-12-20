// What a person reads for each refusal of the export (spec 14).
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const EXPORT_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: { 'export.kind_unknown': 'نوع الملف غير معروف' },
  en: { 'export.kind_unknown': 'That kind of file is not known' },
};
