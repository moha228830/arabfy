// The design review (spec 11.8, DSN-9): a build or edit job that changed the theme does not end before the model has
// looked at what it made. The engine's first stretch ends; if the theme in the workshop is not the one its last look
// saw (or it never looked), it is sent back ONCE, told to look, review against the design list, fix and look again.
// Then the job goes to the gate whatever happened: the review is a push toward better work, never a second gate,
// and its own failure costs the job nothing it had.
//
// "Looked" is the server's fact, not the engine's word: each look writes the fingerprint of the theme it saw into the
// ledger, and the review compares it with the theme pulled from the workshop now. A theme changed after the last look,
// by any means (a file written, a picture generated, a shell command), is a theme not looked at.
// A job that cannot look any more (its three looks are used, the browser reported itself unavailable, or the workshop's
// tool client does not offer the tool) is not sent back for one.
import { MAX_LOOKS_PER_JOB } from '../../domain/tools.ts';
import { themeFingerprint } from '../tools/theme-fingerprint.ts';
import { pullTheme } from '../pull/pull-theme.ts';
import { engineRun } from './engine-pass.ts';
import { failureReasonOf } from './failure.ts';
import type { GateEnding } from './gating.ts';
import { alive, type RunContext } from './run-state.ts';
import { Stopped } from './lease.ts';
import { sameBinaries, sameFiles } from './seed.ts';

/** What the engine is told when it is sent back: the merchant's words stay the merchant's, the rest is the platform's. */
export function reviewInstructions(request: string): string {
  return [
    'لم تنظر إلى ما بنيته بعد آخر تعديل، والعمل لا يُسلَّم قبل نظرة. الثيم في الورشة كما تركته: لا تبدأ من جديد.',
    '1. شغّل `look_at_pages` وراجع الصور على نقاط المراجعة العشر في المهارة، واحدة واحدة، بعينك لا بالتخمين.',
    '2. أصلح ما وجدته بأقل تعديل (وأضف المنتجات المقترحة إن كان المتجر بلا منتجات، وصورة للواجهة ولبلاطات التصنيفات إن ظهرت تدرّجًا لونيًا والتوليد متاح)، ثم انظر مرة أخرى.',
    '3. شغّل `check_theme` حتى ✓، واختم بملخص لا يصف من المتجر إلا ما أعاده `read_store`.',
    '',
    'طلب التاجر الأصلي:',
    request,
  ].join('\n');
}

/** Whether the job should be sent back to look: it changed the theme, can still look, and has not looked at this theme. */
export async function needsReview(ctx: RunContext): Promise<boolean> {
  const { deps } = ctx;
  if (deps.looks === undefined || (ctx.job.kind !== 'build' && ctx.job.kind !== 'edit')) return false;
  try {
    const pulled = await pullTheme(ctx.workshop, deps.config.themeRoot, deps.config.pull);
    alive(ctx);
    if (sameFiles(pulled.files, ctx.seed.files) && sameBinaries(pulled.binaryContents, ctx.seed.binaries)) return false;
    const looked = await deps.looks.state(ctx.storeId, ctx.jobId);
    alive(ctx);
    // No looks left, or looking is known not to work for this job: sending it back would only spend a stretch on nothing.
    if (looked.count >= MAX_LOOKS_PER_JOB || looked.unavailable) return false;
    // A workshop whose tool client does not offer the tool (an image built before it existed) cannot be told to use it.
    if (deps.canLook !== undefined && !(await deps.canLook(ctx.workshop))) return false;
    alive(ctx);
    return looked.lastFingerprint !== themeFingerprint({ files: pulled.files, binaryContents: pulled.binaryContents });
  } catch (error) {
    if (error instanceof Stopped) throw error;
    // Not being able to tell is not a reason to hold the job: it goes to the gate, which judges the theme alone.
    deps.log(`runner.review_check_failed job=${ctx.jobId} ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

export interface ReviewEnd {
  /** How the review stretch ended for the gate: a cost cap in it is judged like any other. */
  readonly ending: GateEnding;
  /** The model's closing words of the review, when it finished. */
  readonly summary: string | undefined;
}

/** The one stretch of review. Never fails the job: whatever the engine does here, what the workshop holds is judged next. */
export async function reviewPass(ctx: RunContext): Promise<ReviewEnd> {
  ctx.sink.push('step', { text: 'design review' });
  const outcome = await engineRun(ctx, 'review', reviewInstructions(ctx.job.request));
  alive(ctx);
  if (outcome.kind === 'finished') return { ending: 'finished', summary: outcome.summary };
  if (outcome.kind === 'question') {
    ctx.deps.log(`runner.review_asked job=${ctx.jobId} the review stretch asked a question; it goes to the gate without an answer`);
    return { ending: 'finished', summary: undefined };
  }
  if (outcome.cause === 'cancelled') throw new Stopped('cancelled');
  ctx.deps.log(`runner.review_failed job=${ctx.jobId} ${outcome.cause}: ${outcome.message.slice(0, 300)}`);
  return { ending: failureReasonOf(outcome) === 'budget_exhausted' ? 'budget' : 'finished', summary: undefined };
}
