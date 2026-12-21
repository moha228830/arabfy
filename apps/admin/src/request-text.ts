// The text of a request as the queue shows it. An upgrade request was stored with the plan's code in it («starter»);
// the console says the plan's name in its own language, like everywhere else.
import { named, type Lang } from './i18n.ts';

const PLAN_IN_TEXT = /(الباقة الحالية:\s*)(starter|growth|scale)(?![A-Za-z])/u;

export function requestNeed(lang: Lang, kind: string, need: string): string {
  if (kind !== 'plan-upgrade') return need;
  return need.replace(PLAN_IN_TEXT, (_whole, lead: string, code: string) => `${lead}${named(lang, 'plan.', code)}`);
}
