// Messages for what the use case itself decides (spec §11.5): a skipped check,
// a timeout, a render failure, a slow page, a browser finding. Each is written
// in both languages. The static checks write their own, next to their code.
import type { GateCheckId, GateProblem } from '../../domain/gate-types.ts';
import type { Dataset, BrowserFinding, BrowserFindingCode } from './types.ts';
import type { Locale } from '../../domain/contract.ts';
import type { RenderFailure } from '../../domain/render-types.ts';

const say = (code: string, en: string, ar: string, file?: string): GateProblem => ({ code, file, message: { en, ar } });

const DATASET_AR: Readonly<Record<Dataset, string>> = { sample: 'بيانات المثال', store: 'بيانات المتجر' };
const LOCALE_AR: Readonly<Record<Locale, string>> = { ar: 'العربية', en: 'الإنجليزية' };

/** Where a page was rendered, for a message: template, language, data set. */
export interface PageLabel {
  readonly template: string;
  readonly locale: Locale;
  readonly dataset: Dataset;
}

const label = (p: PageLabel): string => `page "${p.template}" in ${p.locale} on the ${p.dataset} data`;
const labelAr = (p: PageLabel): string => `الصفحة "${p.template}" باللغة ${LOCALE_AR[p.locale]} على ${DATASET_AR[p.dataset]}`;

export const skipped = (why: { en: string; ar: string }): GateProblem => say('gate.skipped', `skipped: ${why.en}`, `لم يُشغَّل: ${why.ar}`);

export const notRechecked = (): GateProblem =>
  say('gate.not_rechecked', 'not part of the publish re-check, which runs only b2, b3 and b6.', 'ليس من إعادة الفحص عند النشر، فهي تشغّل ب2 وب3 وب6 فقط.');

export const checkTimeout = (id: GateCheckId, ms: number): GateProblem =>
  say('gate.check_timeout', `${id} did not finish within ${String(ms)} ms and is counted as failed.`, `لم ينتهِ الفحص ${id} خلال ${String(ms)} ملّي ثانية فاعتُبر فاشلًا.`);

export const totalTimeout = (id: GateCheckId, ms: number): GateProblem =>
  say('gate.total_timeout', `the gate's total time (${String(ms)} ms) ran out before ${id} could finish, so it is counted as failed.`, `انتهت مهلة البوابة الكلية (${String(ms)} ملّي ثانية) قبل أن يكتمل الفحص ${id} فاعتُبر فاشلًا.`);

export const browserUnavailable = (reason: string): GateProblem =>
  say('infra.browser_unavailable', `the browser checks did not run (${reason}). This is not a problem with the theme, and it is never a pass.`, `لم تعمل فحوص المتصفح (${reason}). ليست هذه مشكلة في الثيم، ولا تُعدّ نجاحًا أبدًا.`);

export const dataUnavailable = (page: PageLabel, message: string): GateProblem =>
  say(
    'infra.data_unavailable',
    `the data for ${label(page)} could not be loaded (${message}). This is not a problem with the theme: try again later.`,
    `تعذّر تحميل البيانات لـ${labelAr(page)} (${message}). ليست هذه مشكلة في الثيم، أعد المحاولة لاحقًا.`,
  );

export function renderFailure(page: PageLabel, failure: Exclude<RenderFailure, { kind: 'data' }>, preexisting: boolean): GateProblem {
  const suffix = preexisting ? '.preexisting' : '';
  const note = preexisting ? ' The published version fails the same way, so this is a warning and does not block.' : '';
  const noteAr = preexisting ? ' النسخة المنشورة تفشل بالطريقة نفسها، فهذا تحذير ولا يمنع.' : '';
  if (failure.kind === 'timeout') {
    return say(`b6.render_timeout${suffix}`, `${label(page)} did not render in time and was stopped.${note}`, `${labelAr(page)} لم تُعرض في الوقت المحدد وأُوقفت.${noteAr}`);
  }
  if (failure.kind === 'budget') {
    return say(`b6.query_budget${suffix}`, `${label(page)} asked for ${String(failure.queries)} data loads; the limit is 40 a page.${note}`, `${labelAr(page)} طلبت ${String(failure.queries)} تحميلًا للبيانات والحد 40 للصفحة.${noteAr}`);
  }
  if (failure.kind === 'output_too_large') {
    return say(`b6.output_too_large${suffix}`, `${label(page)} produced ${String(failure.bytes)} bytes of HTML, over the limit.${note}`, `${labelAr(page)} أنتجت ${String(failure.bytes)} بايت من HTML وهذا فوق الحد.${noteAr}`);
  }
  if (failure.kind === 'missing_template') {
    return say(`b6.template_missing${suffix}`, `the template "${failure.template}" does not exist.${note}`, `القالب "${failure.template}" غير موجود.${noteAr}`);
  }
  return say(`b6.render_error${suffix}`, `${label(page)} failed to render: ${failure.message}${note}`, `فشل عرض ${labelAr(page)}: ${failure.message}${noteAr}`, failure.file);
}

export const slowPage = (page: PageLabel, ms: number, limit: number): GateProblem =>
  say('b11.render_slow', `${label(page)} takes ${String(Math.round(ms))} ms to render warm; the limit is ${String(limit)} ms.`, `عرض ${labelAr(page)} يستغرق ${String(Math.round(ms))} ملّي ثانية والحد ${String(limit)}.`);

const FINDING_TEXT: Readonly<Record<BrowserFindingCode, { en: string; ar: string }>> = {
  'b7.horizontal_scroll': { en: 'the page scrolls sideways', ar: 'الصفحة تُمرَّر أفقيًا' },
  'b7.broken_image': { en: 'an image did not load', ar: 'صورة لم تُحمَّل' },
  'b7.console_error': { en: 'the browser console shows an error', ar: 'وحدة تحكم المتصفح تظهر خطأ' },
  'b7.page_error': { en: 'a script threw an error', ar: 'سكربت رمى خطأ' },
  'b7.external_request': { en: 'the page tried to reach another site', ar: 'الصفحة حاولت الاتصال بموقع آخر' },
  'b7.add_to_cart_missing': { en: 'the add-to-cart form is missing', ar: 'نموذج الإضافة إلى السلة غير موجود' },
  'b7.add_to_cart_not_submitted': { en: 'the add-to-cart form did not submit', ar: 'نموذج الإضافة إلى السلة لم يُرسَل' },
  'b7.cart_link_missing': { en: 'there is no link to the cart', ar: 'لا يوجد رابط إلى السلة' },
  'b7.checkout_form_missing': { en: 'the checkout form is missing', ar: 'نموذج إتمام الطلب غير موجود' },
  'b7.page_not_loaded': { en: 'the page did not load', ar: 'الصفحة لم تُحمَّل' },
  'b8.axe_critical': { en: 'a critical accessibility violation', ar: 'مخالفة حرجة في إمكانية الوصول' },
};

export function browserFinding(finding: BrowserFinding, preexisting: boolean): GateProblem {
  const text = FINDING_TEXT[finding.code];
  const page: PageLabel = { template: finding.template, locale: finding.locale, dataset: finding.dataset };
  const width = finding.width === undefined ? '' : ` at ${String(finding.width)} px`;
  const widthAr = finding.width === undefined ? '' : ` على عرض ${String(finding.width)}`;
  const note = preexisting ? ' The published version has the same problem, so this is a warning and does not block.' : '';
  const noteAr = preexisting ? ' النسخة المنشورة فيها المشكلة نفسها، فهذا تحذير ولا يمنع.' : '';
  return say(
    `${finding.code}${preexisting ? '.preexisting' : ''}`,
    `${text.en} on ${label(page)}${width}: ${finding.detail}${note}`,
    `${text.ar} في ${labelAr(page)}${widthAr}: ${finding.detail}${noteAr}`,
  );
}

/** A check that has no result at all is a defect of the gate, and fails loudly rather than passing by omission. */
export const notRun = (id: GateCheckId): GateProblem => say('gate.not_run', `${id} produced no result; this is a defect of the gate, not of the theme.`, `لم يُنتج الفحص ${id} نتيجة؛ هذا خلل في البوابة وليس في الثيم.`);
