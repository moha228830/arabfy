// What a person reads for each refusal of the notifications module (spec 15).
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const NOTIFICATIONS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'notifications.cursor_invalid': 'مؤشر الصفحة غير صالح',
    'notifications.page_invalid': 'حجم الصفحة غير صالح، الحد الأقصى 100',
  },
  en: {
    'notifications.cursor_invalid': 'The page cursor is not valid',
    'notifications.page_invalid': 'The page size is not valid; the most is 100',
  },
};
