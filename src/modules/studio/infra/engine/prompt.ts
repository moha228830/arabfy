// The prompt of one run: which skill to follow, the context pack (spec 12.2
// rule 9), and the merchant's words verbatim. The merchant's own words are
// never edited or wrapped as someone else's; what surrounds them is labelled.
import type { EngineRunInput } from '../../domain/engine.ts';
import { skillForMode } from './skills.ts';

export function composePrompt(input: EngineRunInput): string {
  const { context } = input;
  const parts: string[] = [`المهمة: ${input.mode}. اتبع المهارة \`${skillForMode(input.mode)}\`.`];
  if (context.storeFacts.trim() !== '') parts.push(`## حقائق المتجر\n${context.storeFacts.trim()}`);
  if (context.recentJobs.length > 0) {
    const jobs = context.recentJobs.map((job) => `- (${job.kind}) طُلب: ${job.request}\n  النتيجة: ${job.summary}`).join('\n');
    parts.push(`## آخر المهام (الأحدث أولًا)\n${jobs}`);
  }
  if (context.answers.length > 0) {
    const answers = context.answers.map((one) => `- سؤال: ${one.question}\n  جواب التاجر: ${one.answer}`).join('\n');
    parts.push(`## الأسئلة التي أُجيب عنها في هذه المهمة\n${answers}`);
  }
  parts.push(`## ${input.mode === 'repair' ? 'مشكلات البوابة التي تصلحها' : 'طلب التاجر'}\n${input.instructions}`);
  return parts.join('\n\n');
}
