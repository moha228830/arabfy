// What a person reads for each refusal of the offers module (spec 15, 18.15). The codes are stable English for machines.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const OFFERS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'offers.not_found': 'العرض غير موجود',
    'offers.name_invalid': 'اكتب اسمًا حتى 120 حرفًا',
    'offers.trigger_invalid': 'اختر متى يظهر العرض',
    'offers.trigger_taken': 'هناك عرض نشط لهذا الشرط',
    'offers.versions_invalid': 'العرض نسخة أو نسختان',
    'offers.product_unknown': 'اختر منتجًا من متجرك',
    'offers.percent_invalid': 'الخصم أكثر من 0 وحتى 90 بالمئة',
    'offers.headline_too_long': 'سطر العرض حتى 120 حرفًا',
    'offers.dates_invalid': 'تاريخ البداية قبل تاريخ النهاية',
    'offers.split_invalid': 'القسمة رقم من 1 إلى 99',
    'offers.pause_first': 'أوقف العرض قبل تعديله',
    'offers.not_available': 'لم يعد هذا العرض متاحًا لطلبك',
  },
  en: {
    'offers.not_found': 'The offer does not exist',
    'offers.name_invalid': 'Write a name of up to 120 characters',
    'offers.trigger_invalid': 'Choose when the offer shows',
    'offers.trigger_taken': 'A live offer already has this condition',
    'offers.versions_invalid': 'An offer has one version or two',
    'offers.product_unknown': 'Choose a product of your store',
    'offers.percent_invalid': 'The discount is above 0 and at most 90 percent',
    'offers.headline_too_long': 'The offer line is up to 120 characters',
    'offers.dates_invalid': 'The start date comes before the end date',
    'offers.split_invalid': 'The split is a number from 1 to 99',
    'offers.pause_first': 'Pause the offer before changing it',
    'offers.not_available': 'This offer is no longer available for your order',
  },
};
