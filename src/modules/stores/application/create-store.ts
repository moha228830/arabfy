// Creating a store (spec 8, 17; IDN-1). The creator becomes the owner, the
// store gets its one default location, and it starts pending review. A subdomain
// the caller chose is refused outright when used, reserved, malformed or held; a
// subdomain made from the name moves on to the next candidate instead. Nothing
// is created by a refused attempt: each attempt is one transaction.
import { OWNER_SCOPES, type Principal } from '../../../kernel/actor.ts';
import { AppError, isAppError } from '../../../kernel/errors.ts';
import { validateSubdomain } from '../../../kernel/http/subdomain.ts';
import type { CurrencyCode } from '../../../kernel/money/currencies.ts';
import { subdomainAttempts, suffixFrom, SUFFIX_LENGTH } from '../domain/subdomain-suggestion.ts';
import {
  DEFAULT_LOCALE,
  DEFAULT_LOCATION_NAME,
  parseCurrency,
  parseLocale,
  parseStoreName,
  type StoreLocale,
  type StoreSummary,
} from '../domain/store.ts';
import { audit, principalOf, type StoresContext } from './context.ts';
import { toSummary } from './summary.ts';

export interface CreateStoreInput {
  readonly name: string;
  /** Chosen by the merchant; made from the name when absent. */
  readonly subdomain?: string;
  readonly currency: string;
  readonly locale?: string;
}

/** The status every new store starts in (spec 17). */
const INITIAL_STATUS = 'pending_review';

/** How many suffixed names are tried before giving up; a clash is a one-in-sixty-million chance each. */
const GENERATED_ATTEMPTS = 6;

export function subdomainProblem(name: string): AppError | undefined {
  const check = validateSubdomain(name);
  return check.ok ? undefined : new AppError('invalid', `store.subdomain_${check.reason}`);
}

function isNameClash(error: unknown): boolean {
  return isAppError(error) && (error.code === 'store.subdomain_taken' || error.code === 'store.subdomain_held');
}

export async function createStore(ctx: StoresContext, principal: Principal, input: CreateStoreInput): Promise<StoreSummary> {
  const who = principalOf(principal);
  const name = parseStoreName(input.name);
  if (name === undefined) throw new AppError('invalid', 'store.name_invalid');
  const currency: CurrencyCode | undefined = parseCurrency(input.currency);
  if (currency === undefined) throw new AppError('invalid', 'store.currency_invalid');
  const locale: StoreLocale | undefined = input.locale === undefined ? DEFAULT_LOCALE : parseLocale(input.locale);
  if (locale === undefined) throw new AppError('invalid', 'store.locale_invalid');

  const chosen = input.subdomain;
  if (chosen !== undefined) {
    const problem = subdomainProblem(chosen);
    if (problem !== undefined) throw problem;
  }
  const candidates: Iterable<string> =
    chosen !== undefined ? [chosen] : subdomainAttempts(name, () => suffixFrom(ctx.random(SUFFIX_LENGTH)), GENERATED_ATTEMPTS);

  const id = ctx.newId();
  for (const subdomain of candidates) {
    const at = ctx.clock.now();
    try {
      return await ctx.repository.inStore(id, async (tx) => {
        await tx.createStore({
          id,
          name,
          subdomain,
          currency,
          locale,
          ownerAccountId: who.id,
          locationId: ctx.newId(),
          locationName: DEFAULT_LOCATION_NAME,
          at,
        });
        await audit(ctx, tx, who, { action: 'store.created', entityType: 'store', entityId: id }, at);
        // Ids and a status only (EVT-2): never the name, the subdomain or the owner's e-mail.
        await tx.appendEvent({
          type: 'store.created',
          entityType: 'store',
          entityId: id,
          entityVersion: 1,
          payload: { ownerId: who.id, status: INITIAL_STATUS },
        });
        const store = await tx.store();
        if (store === undefined) throw new AppError('internal', 'store.vanished');
        return toSummary(store, 'owner', OWNER_SCOPES);
      });
    } catch (error) {
      // A name made for the merchant may clash; try the next. A name the merchant chose never moves on.
      if (chosen !== undefined || !isNameClash(error)) throw error;
    }
  }
  throw new AppError('conflict', 'store.subdomain_unavailable');
}
