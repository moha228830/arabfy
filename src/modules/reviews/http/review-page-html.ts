// The review page of the checkout host (spec 18.15): no script, no inline style; every word of a shopper or a merchant escaped.
import type { ReviewPage } from '../application/service.ts';
import { BODY_MAX, PHOTOS_MAX, TITLE_MAX } from '../application/service.ts';

export type Language = 'ar' | 'en';

const ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text: string): string => text.replaceAll(/[&<>"']/gu, (char) => ESCAPES[char] ?? char);

const WORDS = {
  ar: {
    title: 'قيّم طلبك', stars: 'التقييم', heading: 'العنوان (اختياري)', body: 'رأيك (اختياري)', photos: 'صور (اختياري، حتى 3)', name: 'الاسم الظاهر',
    full: 'اسمي الأول وأول حرف من الأخير', verified: 'مشترٍ موثّق', send: 'إرسال التقييم', again: 'حفظ التعديل', done: 'شكرًا، وصل تقييمك.',
    held: 'شكرًا، وصل تقييمك وسيظهر بعد مراجعة المتجر.', closed: 'هذا التقييم لم يعد قابلًا للتعديل.',
  },
  en: {
    title: 'Review your order', stars: 'Rating', heading: 'Title (optional)', body: 'Your opinion (optional)', photos: 'Photos (optional, up to 3)', name: 'Name shown',
    full: 'My first name and last initial', verified: 'Verified buyer', send: 'Send review', again: 'Save changes', done: 'Thank you, your review is published.',
    held: 'Thank you. Your review will appear after the store has looked at it.', closed: 'This review can no longer be changed.',
  },
} as const;

export const reviewPageTitle = (language: Language): string => WORDS[language].title;

export function reviewBody(page: ReviewPage, language: Language, path: string, notice: { readonly sent?: 'approved' | 'pending'; readonly error?: string }): string {
  const w = WORDS[language];
  const top = [
    `<h1>${w.title}</h1>`,
    notice.sent === undefined ? '' : `<p class="card" role="status">${notice.sent === 'approved' ? w.done : w.held}</p>`,
    notice.error === undefined ? '' : `<p class="error" role="alert">${esc(notice.error)}</p>`,
  ];
  const forms = page.lines.map((line, index) => {
    const review = line.review;
    const name = esc(language === 'ar' ? line.titleAr || line.titleEn : line.titleEn || line.titleAr);
    if (review !== undefined && (review.status === 'hidden' || review.status === 'deleted')) return `<section class="card"><h2>${name}</h2><p>${w.closed}</p></section>`;
    const field = `r${index}`;
    const rating = review?.rating ?? 5;
    const options = [5, 4, 3, 2, 1].map((n) => `<option value="${n}"${n === rating ? ' selected' : ''}>${'★'.repeat(n)} ${n}/5</option>`).join('');
    const verified = review !== undefined && review.author === '';
    return `<section class="card">
<h2>${name}</h2>
<form method="post" action="${esc(path)}" enctype="multipart/form-data">
<input type="hidden" name="line" value="${esc(line.lineId)}">
<label for="${field}-rating">${w.stars}</label>
<select id="${field}-rating" name="rating">${options}</select>
<label for="${field}-title">${w.heading}</label>
<input id="${field}-title" name="title" maxlength="${TITLE_MAX}" value="${esc(review?.title ?? '')}">
<label for="${field}-body">${w.body}</label>
<textarea id="${field}-body" name="body" rows="4" maxlength="${BODY_MAX}">${esc(review?.body ?? '')}</textarea>
<label for="${field}-photos">${w.photos}</label>
<input id="${field}-photos" type="file" name="photo" accept="image/png,image/jpeg,image/webp" multiple data-max="${PHOTOS_MAX}">
<label for="${field}-name">${w.name}</label>
<select id="${field}-name" name="name_mode"><option value="name"${verified ? '' : ' selected'}>${w.full}</option><option value="verified"${verified ? ' selected' : ''}>${w.verified}</option></select>
<button type="submit">${review === undefined ? w.send : w.again}</button>
</form>
</section>`;
  });
  return [...top, ...forms].join('\n');
}

/** The link an order's own page carries to the review of what was bought (spec 18.15). */
export function reviewLinkHtml(link: string, language: Language): string {
  return `<p class="review-link"><a href="${esc(link)}">${language === 'ar' ? 'قيّم مشترياتك' : 'Review what you bought'}</a></p>\n`;
}
