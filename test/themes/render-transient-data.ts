// A data module whose failures are chosen by the store id, for the tests of
// how a failing database is told apart from a failing theme (spec 11.6, 15).
// The pool loads it in a worker through its `dataModule` option.
import type { Locale } from '../../src/modules/themes/domain/contract.ts';
import type { DataSourceRef } from '../../src/modules/themes/domain/render-types.ts';
import type { StorefrontData } from '../../src/modules/themes/domain/storefront-data.ts';
import type { OpenedStorefront } from '../../src/modules/themes/infra/data/opened.ts';
import { openStorefrontData as openFake } from '../support/fake-storefront.ts';

/** An error shaped like the one `pg` throws: a message, and a SQLSTATE in `code`. */
export function pgError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code, severity: 'ERROR' });
}

/** An error shaped like a socket failure. */
export function socketError(code: string): Error {
  return Object.assign(new Error(`connect ${code} 127.0.0.1:5432`), { code, syscall: 'connect' });
}

const FAILS_ON_READ: Readonly<Record<string, () => Error>> = {
  'statement-timeout': () => pgError('57014', 'canceling statement due to statement timeout'),
  'too-many-clients': () => pgError('53300', 'sorry, too many clients already'),
  'admin-shutdown': () => pgError('57P01', 'terminating connection due to administrator command'),
  'lost-connection': () => new Error('Connection terminated unexpectedly'),
  'reset-socket': () => socketError('ECONNRESET'),
  // Not the database being busy: a bug in a query. It must stay a plain failure.
  'undefined-table': () => pgError('42P01', 'relation "nope" does not exist'),
  'plain-bug': () => new Error('a bug in the data layer'),
};

const FAILS_ON_OPEN: Readonly<Record<string, () => Error>> = {
  'open-refused': () => socketError('ECONNREFUSED'),
  'open-too-many': () => pgError('53300', 'sorry, too many clients already'),
  'open-bug': () => new Error('the opener is broken'),
};

export async function openStorefrontData(ref: DataSourceRef, locale: Locale): Promise<OpenedStorefront> {
  const storeId = ref.kind === 'store' ? ref.storeId : '';
  const opening = FAILS_ON_OPEN[storeId];
  if (opening !== undefined) throw opening();
  const opened = await openFake(ref, locale);
  if (storeId === 'slow-data') {
    // The database answers, but late: the render waits on it for 300 ms.
    const slow: StorefrontData = { ...opened.data, shop: async (...args) => { await new Promise((resolve) => setTimeout(resolve, 300)); return opened.data.shop(...args); } };
    return { data: slow, close: () => opened.close() };
  }
  const reading = FAILS_ON_READ[storeId];
  if (reading === undefined) return opened;
  const data: StorefrontData = { ...opened.data, shop: () => Promise.reject(reading()) };
  return { data, close: () => opened.close() };
}
