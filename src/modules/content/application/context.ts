// What every content use case shares: the repository, the clock, ids, the mail
// to the store and the store directory. All can be replaced in a test.
import { refuseAi, requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { newId } from '../../../kernel/ids.ts';
import { FORM_LIMITS } from '../domain/forms.ts';
import type { ContentRepository, ContentTransaction, FormMailer, StoreDirectory } from './ports.ts';

/** The flood limits of spec 9.5, as a deployment or a test may set them. */
export interface FormRateLimits {
  readonly perIp: number;
  readonly perStore: number;
  readonly ipWindowMs: number;
  readonly storeWindowMs: number;
}

export interface ContentDeps {
  readonly repository: ContentRepository;
  readonly mailer: FormMailer;
  readonly stores: StoreDirectory;
  readonly clock?: Clock;
  readonly newId?: () => string;
  readonly rate?: Partial<FormRateLimits>;
}

export interface ContentContext {
  readonly repository: ContentRepository;
  readonly mailer: FormMailer;
  readonly stores: StoreDirectory;
  readonly clock: Clock;
  readonly newId: () => string;
  readonly rate: FormRateLimits;
}

export function contextOf(deps: ContentDeps): ContentContext {
  return {
    repository: deps.repository,
    mailer: deps.mailer,
    stores: deps.stores,
    clock: deps.clock ?? systemClock,
    newId: deps.newId ?? newId,
    rate: {
      perIp: deps.rate?.perIp ?? FORM_LIMITS.perIp,
      perStore: deps.rate?.perStore ?? FORM_LIMITS.perStore,
      ipWindowMs: deps.rate?.ipWindowMs ?? FORM_LIMITS.ipWindowMs,
      storeWindowMs: deps.rate?.storeWindowMs ?? FORM_LIMITS.storeWindowMs,
    },
  };
}

/**
 * The guard every panel use case calls first: the actor holds the scope in its own store. An AI job is refused
 * unless the use case opts it in with `{ ai: true }` (spec 12.5): what the AI may do is a short list, not what is left over.
 */
export function guard(actor: Actor | undefined, scope: Scope, options: { readonly ai?: true } = {}): Actor {
  if (actor !== undefined && options.ai !== true) refuseAi(actor);
  return requireScope(actor, actor?.storeId ?? '', scope);
}

/**
 * Opens the actor's store transaction for a write the AI may make. When the actor is an AI job the transaction says
 * so (migration 0042), so what the job writes is not counted as a person touching its drafts; for anyone else it
 * says nothing, and the write is a person's.
 */
export function inStoreAs<T>(ctx: ContentContext, who: Actor, work: (tx: ContentTransaction) => Promise<T>): Promise<T> {
  return ctx.repository.inStore(who.storeId, async (tx) => {
    if (who.kind === 'ai_job') await tx.actingAsAi();
    return work(tx);
  });
}
