// Several items in one call, one use case each (every use case is its own
// transaction, as for a merchant): in order, and the first refusal ends the call.
// The refusal keeps its own kind and code, and says which item it was and which
// ones were saved before it, so the model neither repeats the saved ones nor
// believes the whole call failed.
import { AppError } from '../../../../kernel/errors.ts';

export async function inOrder<I, O>(items: readonly I[], run: (item: I, index: number) => Promise<O>, label: (done: O) => string): Promise<O[]> {
  const done: O[] = [];
  for (const [index, item] of items.entries()) {
    try {
      done.push(await run(item, index));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      throw new AppError(error.kind, error.code, { details: { ...error.details, item: index + 1, saved: done.map(label) }, cause: error });
    }
  }
  return done;
}
