// How full a plan bar is, as a word the style sheet colours: green while there is room, amber from 80% (the
// mail the platform sends at 80% says the same), red only when the limit is reached.
export type UsageLevel = 'ok' | 'warn' | 'full';

export function usageLevel(used: number, limit: number | null): UsageLevel {
  if (limit === null) return 'ok';
  if (limit <= 0 || used >= limit) return 'full';
  return used * 5 >= limit * 4 ? 'warn' : 'ok';
}
