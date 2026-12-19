// A database that is busy or gone is an `unavailable` (spec 15), which the use
// case answers with a 503 and Retry-After; any other failure goes on as it is.
import { AppError } from '../../../../kernel/errors.ts';
import { isTransientDataError } from '../render/transient.ts';

export async function orUnavailable<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (isTransientDataError(error)) throw new AppError('unavailable', 'storefront.data_unavailable', { cause: error });
    throw error;
  }
}
