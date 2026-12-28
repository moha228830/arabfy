// What a person reads for each refusal of the campaigns module (spec 15, 18.15). The codes are stable English for machines.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const CAMPAIGNS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'campaigns.not_found': 'الحملة غير موجودة',
    'campaigns.name_invalid': 'اكتب اسمًا للحملة، حتى 120 حرفًا',
    'campaigns.segment_invalid': 'الشريحة غير موجودة',
    'campaigns.content_invalid': 'محتوى الرسالة غير مكتمل أو أطول من الحد',
    'campaigns.wrong_state': 'حالة الحملة لا تسمح بهذا الإجراء',
    'campaigns.no_own_address': 'لا يوجد بريد لحسابك نرسل إليه التجربة',
    'campaigns.unsubscribe_title': 'إلغاء الاشتراك',
    'campaigns.unsubscribe_ask': 'لن تصلك عروض هذا المتجر بالبريد بعد الإلغاء.',
    'campaigns.unsubscribe_confirm': 'تأكيد إلغاء الاشتراك',
    'campaigns.unsubscribe_done': 'أُلغي اشتراكك.',
  },
  en: {
    'campaigns.not_found': 'The campaign does not exist',
    'campaigns.name_invalid': 'Write a name for the campaign, up to 120 characters',
    'campaigns.segment_invalid': 'The segment does not exist',
    'campaigns.content_invalid': 'The message is incomplete or longer than allowed',
    'campaigns.wrong_state': 'The campaign’s state does not allow this',
    'campaigns.no_own_address': 'Your account has no e-mail address to send the test to',
    'campaigns.unsubscribe_title': 'Unsubscribe',
    'campaigns.unsubscribe_ask': 'You will no longer get this store’s offers by e-mail.',
    'campaigns.unsubscribe_confirm': 'Confirm unsubscribe',
    'campaigns.unsubscribe_done': 'You are unsubscribed.',
  },
};
