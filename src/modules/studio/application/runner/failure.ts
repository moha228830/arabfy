// How a run ends badly, said honestly (spec 12.2 rule 6): a typed reason, and
// the sentence the merchant reads for it. Raw engine or provider text is never
// shown; it goes to the log.
import type { GateResult } from '../../../themes/index.ts';
import type { FailureReason } from '../../domain/job.ts';
import type { EngineOutcome } from '../../domain/engine.ts';

export const MERCHANT_MESSAGES: Readonly<Record<FailureReason, string>> = {
  provider_unavailable: 'مشكلة مؤقتة عند مزوّد الذكاء الاصطناعي. جرّب مرة أخرى بعد قليل.',
  budget_exhausted: 'انتهى الرصيد المخصّص لهذه المهمة.',
  design_rejected: 'التصميم لم يجتز الفحص بعد محاولات الإصلاح، وبقي متجرك على نسخته المنشورة.',
  nothing_changed: 'لم يتغيّر شيء في المتجر.',
  recoveries_exhausted: 'تعذّر إكمال البناء بعد عدة محاولات. جرّب مرة أخرى.',
  engine_error: 'تعذّر إكمال البناء. جرّب مرة أخرى.',
  busy: 'الخدمة مشغولة الآن. جرّب بعد قليل.',
  draft_moved: 'تغيّرت مسودة التصميم أثناء البناء، فلم نكتب فوقها. أعد الطلب ليبني على آخر تعديل.',
};

export function merchantMessage(reason: FailureReason): string {
  return MERCHANT_MESSAGES[reason];
}

type Failed = Extract<EngineOutcome, { readonly kind: 'failed' }>;

/** The relay says a cap was hit with these words (type `cost_cap`, code `<cap>_cap_reached`, or the request limit). */
const BUDGET = /cost[_ ]cap|_cap_reached|request_limit|\b402\b/iu;

/** The reason a failed engine run gives the job. A provider that is down is temporary; one that refused for money is not. */
export function failureReasonOf(outcome: Failed): FailureReason {
  if (outcome.cause === 'provider') return BUDGET.test(outcome.message) ? 'budget_exhausted' : 'provider_unavailable';
  return 'engine_error';
}

const MAX_PROBLEMS = 40;

/** What the engine is told to fix: every failed check's problems, in English (the model's working language here). */
export function problemsText(result: GateResult): string {
  const lines = result.checks
    .filter((check) => check.outcome === 'fail')
    .flatMap((check) => check.problems.map((p) => `- [${check.id}] ${p.code}${p.file === undefined ? '' : ` in ${p.file}`}: ${p.message.en}`));
  const shown = lines.slice(0, MAX_PROBLEMS);
  const more = lines.length > shown.length ? [`- ... and ${String(lines.length - shown.length)} more`] : [];
  return ['The theme did not pass the checks. Fix exactly these problems, change nothing else, and finish:', ...shown, ...more].join('\n');
}

/** What the engine is told to fix in its drafts: each one named by its stable code, so it can find the draft and the reason. */
export function dataProblemsText(problems: readonly { readonly code: string; readonly entity: string; readonly id: string; readonly label: string; readonly detail?: string }[]): string {
  const lines = problems.slice(0, MAX_PROBLEMS).map((p) => `- ${p.code} (${p.entity} ${p.id}, ${p.label})${p.detail === undefined ? '' : `: ${p.detail}`}`);
  const more = problems.length > lines.length ? [`- ... and ${String(problems.length - lines.length)} more`] : [];
  return ['The drafts you made did not pass the data check. Fix exactly these (change the draft, or the type it belongs to), change nothing else, and finish:', ...lines, ...more].join('\n');
}
