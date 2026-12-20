// What a person reads for each refusal of the metrics module (spec 15, 17).
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const METRICS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: { 'metrics.admin_only': 'مقاييس المنتج لمدير المنصة وحده' },
  en: { 'metrics.admin_only': 'Product metrics are for the platform admin only' },
};
