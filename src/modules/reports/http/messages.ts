import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const REPORTS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'reports.kind_unknown': 'هذا التقرير غير معروف',
    'reports.date_invalid': 'التاريخ غير صحيح',
    'reports.range_inverted': 'تاريخ البداية بعد تاريخ النهاية',
    'reports.range_too_long': 'المدة أطول من ثلاث سنوات',
    'reports.tax_not_registered': 'تقرير الضريبة للمتاجر المسجّلة في الضريبة',
    'reports.export_busy': 'يوجد ملف قيد التجهيز، انتظر حتى ينتهي',
    'reports.link_invalid': 'انتهى الرابط أو غير صحيح',
  },
  en: {
    'reports.kind_unknown': 'That report is not known',
    'reports.date_invalid': 'The date is not valid',
    'reports.range_inverted': 'The start date is after the end date',
    'reports.range_too_long': 'The range is longer than three years',
    'reports.tax_not_registered': 'The tax report is for stores registered for tax',
    'reports.export_busy': 'A file is being prepared; wait until it is done',
    'reports.link_invalid': 'The link has ended or is not valid',
  },
};
