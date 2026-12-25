// What a person reads for each refusal of the payments module. The codes are stable English for machines.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const PAYMENTS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'payments.method_unavailable': 'طريقة الدفع هذه غير متاحة',
    'payments.nothing_to_pay': 'لا مبلغ يُدفع في هذا الطلب',
    'payments.hold_over': 'انتهت مهلة هذه المحاولة، ابدأ الدفع من جديد',
    'payments.provider_unavailable': 'تعذّر بدء الدفع الآن، حاول لاحقًا',
    'payments.notification_rejected': 'إشعار الدفع غير مقبول',
  },
  en: {
    'payments.method_unavailable': 'This payment method is not available',
    'payments.nothing_to_pay': 'There is nothing to pay in this order',
    'payments.hold_over': 'This attempt timed out, start the payment again',
    'payments.provider_unavailable': 'The payment could not be started right now, try again later',
    'payments.notification_rejected': 'The payment notification was not accepted',
  },
};
