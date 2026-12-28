// What a person reads for each refusal of the reviews module (spec 15, 18.15). The codes are stable English for machines.
import type { Dictionary, Language } from '../../../kernel/http/messages.ts';

export const REVIEWS_MESSAGES: Readonly<Record<Language, Dictionary>> = {
  ar: {
    'reviews.not_found': 'التقييم غير موجود',
    'reviews.link_invalid': 'هذا الرابط لا يعمل',
    'reviews.rating_invalid': 'اختر من نجمة إلى خمس',
    'reviews.text_too_long': 'العنوان حتى 100 حرف، والنص حتى 2000 حرف',
    'reviews.too_many_photos': 'ثلاث صور على الأكثر',
    'reviews.closed': 'لا يمكن تعديل هذا التقييم',
    'reviews.words_invalid': 'القائمة حتى 200 كلمة، وكل كلمة حتى 60 حرفًا',
    'reviews.reply_invalid': 'اكتب ردًّا حتى 1000 حرف',
    'reviews.reply_once': 'رددت على هذا التقييم من قبل',
  },
  en: {
    'reviews.not_found': 'The review does not exist',
    'reviews.link_invalid': 'This link does not work',
    'reviews.rating_invalid': 'Choose one to five stars',
    'reviews.text_too_long': 'The title is up to 100 characters and the text up to 2000',
    'reviews.too_many_photos': 'At most three photos',
    'reviews.closed': 'This review can no longer be changed',
    'reviews.words_invalid': 'The list holds up to 200 words of up to 60 characters',
    'reviews.reply_invalid': 'Write a reply of up to 1000 characters',
    'reviews.reply_once': 'You have replied to this review already',
  },
};
