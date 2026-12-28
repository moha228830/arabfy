import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const CONFIRMATIONS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'confirmations.not_found': 'الطلب غير موجود.',
    'confirmations.cursor_invalid': 'الصفحة المطلوبة غير صالحة.',
    'confirmations.page_invalid': 'الصفحة المطلوبة غير صالحة.',
    'confirmations.settings_invalid': 'إعدادات التأكيد غير صالحة.',
    'confirmations.channel_off': 'فعّل تطبيق واتساب أولًا.',
    'confirmations.order_moved': 'الطلب لم يعد بانتظار التأكيد.',
    'confirmations.answered': 'أجاب العميل من قبل.',
    'confirmations.resend_too_soon': 'انتظر عشر دقائق قبل إعادة الإرسال.',
    'confirmations.resend_limit': 'وصلت إلى الحد الأقصى لإعادة الإرسال لهذا الطلب.',
  },
  en: {
    'confirmations.not_found': 'The order was not found.',
    'confirmations.cursor_invalid': 'That page is not valid.',
    'confirmations.page_invalid': 'That page is not valid.',
    'confirmations.settings_invalid': 'The confirmation settings are not valid.',
    'confirmations.channel_off': 'Enable the WhatsApp app first.',
    'confirmations.order_moved': 'The order is no longer waiting for confirmation.',
    'confirmations.answered': 'The shopper has already answered.',
    'confirmations.resend_too_soon': 'Wait ten minutes before sending again.',
    'confirmations.resend_limit': 'This order has had as many resends as allowed.',
  },
};
