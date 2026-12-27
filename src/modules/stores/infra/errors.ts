// What the database says when one of its rules refuses, turned into the
// module's own errors. The rules are the database's (migration 0008); this only
// gives each refusal the code the page and the tests know.
import { AppError } from '../../../kernel/errors.ts';

interface PgFailure {
  readonly code: string | undefined;
  readonly constraint: string | undefined;
  readonly message: string;
}

function pgFailure(error: unknown): PgFailure | undefined {
  if (typeof error !== 'object' || error === null || !('message' in error) || typeof error.message !== 'string') return undefined;
  const code = 'code' in error && typeof error.code === 'string' ? error.code : undefined;
  const constraint = 'constraint' in error && typeof error.constraint === 'string' ? error.constraint : undefined;
  return { code, constraint, message: error.message };
}

// The sentences of these two are the plans module's (http/messages.ts), joined with the rest at the composition root.
const PLAN_LIMIT_CODES: Readonly<Record<string, string>> = { stores: 'plan.stores_limit', staff: 'plan.staff_limit' };

const UNIQUE_VIOLATION = '23505';
const FOREIGN_KEY_VIOLATION = '23503';

/** The module's error for a refusal by the database, or the error itself when it is not one. */
export function translate(error: unknown): unknown {
  if (error instanceof AppError) return error;
  const failure = pgFailure(error);
  if (failure === undefined) return error;
  const { code, constraint, message } = failure;
  if (code === UNIQUE_VIOLATION && constraint === 'stores_subdomain_live_key') return new AppError('conflict', 'store.subdomain_taken', { cause: error });
  if (code === UNIQUE_VIOLATION && constraint === 'store_roles_name_key') return new AppError('conflict', 'store.role_name_taken', { cause: error });
  if (code === UNIQUE_VIOLATION && constraint === 'store_members_pkey') return new AppError('conflict', 'store.member_exists', { cause: error });
  // A member is an account (migration 0009); a stranger's id is answered like an absent thing.
  if (code === FOREIGN_KEY_VIOLATION && constraint === 'store_members_account_fkey') return new AppError('not_found', 'store.account_not_found', { cause: error });
  // A plan limit (migration 0025): `plans.limit_stores: 3`. The action is refused and nothing is deleted.
  const limit = /^plans\.limit_(stores|staff): (\d+)/u.exec(message);
  const planCode = limit === null ? undefined : PLAN_LIMIT_CODES[limit[1] ?? ''];
  if (limit !== null && planCode !== undefined) return new AppError('limit', planCode, { cause: error, details: { limit: Number(limit[2]) } });
  if (message.startsWith('stores.subdomain_held')) return new AppError('conflict', 'store.subdomain_held', { cause: error });
  if (message.startsWith('stores.transition')) return new AppError('conflict', 'store.transition_invalid', { cause: error });
  if (message.startsWith('stores.pause')) return new AppError('conflict', 'store.transition_invalid', { cause: error });
  if (message.startsWith('stores.window')) return new AppError('conflict', 'store.retention_over', { cause: error });
  if (message.startsWith('store_members.owner_protected') || message.startsWith('store_members.immutable')) {
    return new AppError('conflict', 'store.owner_protected', { cause: error });
  }
  return error;
}
