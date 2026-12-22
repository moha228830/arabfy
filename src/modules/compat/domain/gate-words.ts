// What the platform itself says of the design's check, and of how a build ended, in the two
// languages of the page. These are the platform's words, not the AI's: the AI may say it passed,
// the gate decides, and the merchant is told what the gate decided.
import type { Language } from './step-words.ts';

const MAX_REASONS = 3;

const GATE_FAILED = { ar: 'لم يجتز التصميم فحص المنصّة', en: 'The design did not pass the platform\'s check' } as const;
const DATA_FAILED = { ar: 'لم تجتز المنتجات التجريبية فحص البيانات', en: 'The sample products did not pass the data check' } as const;
const FIXING = { ar: 'يعيد الذكاء إصلاحه الآن.', en: 'The AI is fixing it now.' } as const;
const GATE_PASSED = { ar: 'اجتاز التصميم فحص المنصّة،', en: 'The design passed the platform\'s check' } as const;
const PUBLISHED = { ar: 'ونُشر متجرك.', en: 'and your store is published.' } as const;
const NOT_PUBLISHED = { ar: 'وهو جاهز للمعاينة، اضغط نشر ليراه زبائنك.', en: 'and is ready to preview. Press publish so your customers can see it.' } as const;
const DRAFTS_PASSED = { ar: 'اجتازت المسودّات فحص المنصّة، وهي بانتظار مراجعتك.', en: 'The drafts passed the platform\'s check and are waiting for your review.' } as const;

const REJECTED_FINAL = {
  ar: 'لم يجتز التصميم فحص المنصّة بعد محاولات الإصلاح، فبقي متجرك على نسخته المنشورة.',
  en: 'The design did not pass the platform\'s check after the repair attempts, so your store stays on its published version.',
} as const;

const DRAFT_MOVED = {
  ar: 'تغيّرت مسودة التصميم أثناء البناء، فلم نكتب فوقها. أعد الطلب ليبني على آخر تعديل.',
  en: 'The design draft changed while the build ran, so nothing was overwritten. Send the request again so it builds on the latest edit.',
} as const;

export interface Reason {
  readonly ar: string;
  readonly en: string;
}

/** Up to three of the gate's own problem sentences, without file names, joined as one clause. */
export function reasonsText(reasons: readonly Reason[], language: Language): string {
  const seen = new Set<string>();
  for (const reason of reasons) {
    const one = reason[language].replaceAll(/[\w.-]+\/[\w./-]+/gu, '').replaceAll(/\s+/gu, ' ').trim();
    if (one !== '') seen.add(one.replace(/[.。]+$/u, ''));
    if (seen.size >= MAX_REASONS) break;
  }
  return [...seen].join(language === 'ar' ? '؛ ' : '; ');
}

export function gateFailed(checker: string, reasons: string, language: Language): string {
  const head = checker === 'data_check' ? DATA_FAILED[language] : GATE_FAILED[language];
  return reasons === '' ? `${head}.` : `${head}: ${reasons}.`;
}

export const fixingNow = (language: Language): string => FIXING[language];
export const rejectedFinal = (language: Language): string => REJECTED_FINAL[language];
export const draftMoved = (language: Language): string => DRAFT_MOVED[language];

export function gatePassed(published: boolean, language: Language): string {
  return `${GATE_PASSED[language]} ${(published ? PUBLISHED : NOT_PUBLISHED)[language]}`;
}

export const draftsPassed = (language: Language): string => DRAFTS_PASSED[language];
