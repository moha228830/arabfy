// What a person reads for each refusal of the content module (spec 15, 17). The
// codes are stable English for machines; these are the sentences. Details such
// as the versions that use a field travel beside the sentence, not inside it.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const CONTENT_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'content.type_not_found': 'نوع المحتوى غير موجود',
    'content.type_exists': 'يوجد نوع بهذا المعرّف من قبل',
    'content.type_limit': 'بلغ المتجر الحد الأقصى: 50 نوعًا من المحتوى',
    'content.handle_invalid': 'المعرّف حروف لاتينية صغيرة وأرقام وشرطة سفلية، ويبدأ بحرف',
    'content.name_invalid': 'اكتب اسمًا للنوع بالعربية أو بالإنجليزية، في 100 حرف أو أقل',
    'content.fields_invalid': 'تعريف الحقول غير صالح',
    'content.fields_limit': 'للنوع 40 حقلًا كحد أقصى',
    'content.field_in_use': 'لا يمكن حذف الحقل أو تغيير نوعه، فهناك نسخ من الثيم تقرؤه. أخفِ الحقل بدلًا من ذلك، أو احذف تلك النسخ أولًا',
    'content.type_in_use': 'لا يمكن حذف النوع، فهناك نسخ من الثيم تقرؤه. احذف تلك النسخ أولًا',
    'content.entry_not_found': 'الإدخال غير موجود',
    'content.entry_limit': 'بلغ النوع الحد الأقصى: 2000 إدخال',
    'content.field_unknown': 'هذا الحقل ليس من حقول النوع',
    'content.value_invalid': 'قيمة الحقل غير صالحة',
    'content.status_invalid': 'حالة الإدخال: مسودة أو منشور أو مؤرشف',
    'content.position_invalid': 'الترتيب رقم صحيح موجب',
    'content.submission_not_found': 'الرسالة غير موجودة',
    'form.rejected': 'تعذّر إرسال النموذج',
    'form.rate_limited': 'محاولات كثيرة، حاول لاحقًا',
    'form.field_invalid': 'بيانات النموذج غير صالحة',
  },
  en: {
    'content.type_not_found': 'That content type does not exist',
    'content.type_exists': 'A content type with that handle already exists',
    'content.type_limit': 'The store has reached its limit of 50 content types',
    'content.handle_invalid': 'The handle is lowercase Latin letters, digits and underscores, starting with a letter',
    'content.name_invalid': 'Give the type a name in Arabic or English, up to 100 characters',
    'content.fields_invalid': 'The field definitions are not valid',
    'content.fields_limit': 'A type has at most 40 fields',
    'content.field_in_use': 'The field cannot be removed or change type: theme versions read it. Hide the field instead, or delete those versions first',
    'content.type_in_use': 'The type cannot be deleted: theme versions read it. Delete those versions first',
    'content.entry_not_found': 'That entry does not exist',
    'content.entry_limit': 'The type has reached its limit of 2000 entries',
    'content.field_unknown': 'That is not a field of the type',
    'content.value_invalid': 'The value of the field is not valid',
    'content.status_invalid': 'An entry is a draft, active or archived',
    'content.position_invalid': 'The position is a positive whole number',
    'content.submission_not_found': 'That message does not exist',
    'form.rejected': 'The form could not be sent',
    'form.rate_limited': 'Too many attempts, try again later',
    'form.field_invalid': 'The form data is not valid',
  },
};
