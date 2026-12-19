// Reading what dsh sends during a turn: its questions, messages and calls.
//
// Moved from nobel src/engines/dsh/session.ts at 540d4b99 (`questionsOf`,
// `visibleText`, `describeCall`, `usageOf`), rewritten without casts. Dropped:
// `answerFor` and the card text, which answered a question inside the same
// session; here a question closes the run and the answer arrives in the next
// run's context pack (spec 12.2 rule 9).
import { isRecord, listOf, numberOf, recordOf, textOf } from './json.ts';

export interface DshQuestionItem {
  readonly id: string;
  readonly question: string;
  readonly detail?: string;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  readonly multiSelect: boolean;
}

export interface DshUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export function questionsOf(request: unknown): DshQuestionItem[] {
  const out: DshQuestionItem[] = [];
  for (const raw of listOf(recordOf(request)['questions'])) {
    const item = recordOf(raw);
    const id = textOf(item['id']);
    const question = textOf(item['question']);
    if (id === undefined || question === undefined) continue;
    const detail = textOf(item['detail']);
    const options = listOf(item['options']).flatMap((option) => {
      const label = textOf(recordOf(option)['label']);
      const description = textOf(recordOf(option)['description']);
      return label === undefined ? [] : [{ label, ...(description === undefined ? {} : { description }) }];
    });
    out.push({
      id,
      question,
      ...(detail !== undefined && detail.trim() !== '' ? { detail } : {}),
      options,
      multiSelect: item['multiSelect'] === true || item['multi_select'] === true,
    });
  }
  return out;
}

/** The visible text of one assistant message: its text blocks, joined. */
export function visibleText(message: unknown): string {
  return listOf(recordOf(message)['content'])
    .flatMap((block) => {
      const one = recordOf(block);
      const text = textOf(one['text']);
      return one['type'] === 'text' && text !== undefined ? [text] : [];
    })
    .join('')
    .trim();
}

export function usageOf(value: unknown): DshUsage | undefined {
  const usage = recordOf(value);
  const inputTokens = numberOf(usage['inputTokens']);
  const outputTokens = numberOf(usage['outputTokens']);
  return inputTokens === undefined || outputTokens === undefined ? undefined : { inputTokens, outputTokens };
}

/** The one argument that says what a call is doing, when the call has one. */
const SUBJECT_KEYS = ['command', 'file_path', 'path', 'pattern', 'url', 'query', 'description', 'prompt'] as const;

/** The path a file-writing call touches, from its JSON arguments, when it names one. */
export function pathOfCall(argumentsJson: string): string | undefined {
  try {
    const args: unknown = JSON.parse(argumentsJson);
    if (!isRecord(args)) return undefined;
    return textOf(args['file_path']) ?? textOf(args['path']);
  } catch {
    return undefined;
  }
}

export function describeCall(name: string, argumentsJson: string): string {
  let subject = '';
  try {
    const args: unknown = JSON.parse(argumentsJson);
    if (isRecord(args)) {
      for (const key of SUBJECT_KEYS) {
        const value = textOf(args[key]);
        if (value !== undefined && value !== '') {
          subject = value;
          break;
        }
      }
    }
  } catch {
    // Arguments that do not parse still name the tool.
  }
  const line = subject.replaceAll(/\s+/g, ' ').trim();
  return line === '' ? name : `${name} - ${line.length > 160 ? `${line.slice(0, 159)}...` : line}`;
}
