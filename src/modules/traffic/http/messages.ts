import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const TRAFFIC_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: { 'traffic.period_invalid': 'الفترة غير صحيحة: اختر تاريخين لا يزيد ما بينهما على 400 يوم' },
  en: { 'traffic.period_invalid': 'The period is not valid: choose two dates no more than 400 days apart' },
};
