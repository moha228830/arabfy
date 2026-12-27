// The words and the kind of one action of the audit log (spec 18.13).
import { CATEGORIES, LABELS, type Category, type Words } from './labels.ts';

export interface Described {
  readonly category: Category;
  readonly words: Words;
}

const BY_KEY: ReadonlyMap<string, Described> = new Map(CATEGORIES.flatMap((category) => Object.entries(LABELS[category] ?? {}).map(([key, words]) => [key, { category, words }] as const)));

/** The tool calls of an AI job are one action each (`TOOL <name>`). */
const TOOL_PREFIX = 'TOOL ';

export function describeAction(action: string): Described {
  const known = BY_KEY.get(action);
  if (known !== undefined) return known;
  if (action.startsWith(TOOL_PREFIX)) {
    const tool = action.slice(TOOL_PREFIX.length);
    return { category: 'ai', words: [`أداة الذكاء الاصطناعي: ${tool}`, `AI tool: ${tool}`] };
  }
  // A read that was refused is written too; it has no words of its own.
  if (action.startsWith('GET ')) return { category: 'other', words: ['محاولة اطلاع', 'Tried to view'] };
  return { category: 'other', words: ['إجراء', 'Action'] };
}

export function hasLabel(action: string): boolean {
  return BY_KEY.has(action);
}

/** The actions of one kind, for filtering; `ai` is the tool calls, matched by their prefix. */
export function actionsOf(category: Category): readonly string[] {
  return Object.keys(LABELS[category] ?? {});
}
