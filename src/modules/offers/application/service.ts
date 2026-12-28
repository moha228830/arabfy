// The merchant's offers (scopes `read_marketing` / `write_marketing`): write, start, stop, and read what each version did (spec 18.15).
import { requireScope, type Actor, type Scope } from '../../../kernel/actor.ts';
import { systemClock, type Clock } from '../../../kernel/clock.ts';
import { AppError } from '../../../kernel/errors.ts';
import { newId } from '../../../kernel/ids.ts';
import { cleanOffer, verdict, type OfferDraft, type OfferInput, type Verdict } from '../domain/offer.ts';
import type { MerchantOffersTx, Offer, OffersRepository, VersionStats } from './ports.ts';

export interface OfferReport {
  readonly offer: Offer;
  readonly versions: readonly VersionStats[];
  readonly verdict: Verdict;
}

export interface OffersService {
  list(actor: Actor | undefined): Promise<readonly OfferReport[]>;
  create(actor: Actor | undefined, input: OfferInput): Promise<{ readonly id: string }>;
  /** A live offer is paused before it is changed: its numbers are of one wording. */
  update(actor: Actor | undefined, id: string, input: OfferInput): Promise<void>;
  activate(actor: Actor | undefined, id: string): Promise<void>;
  pause(actor: Actor | undefined, id: string): Promise<void>;
  remove(actor: Actor | undefined, id: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

async function found(tx: MerchantOffersTx, id: string): Promise<Offer> {
  const offer = UUID.test(id) ? await tx.find(id) : undefined;
  if (offer === undefined) throw new AppError('not_found', 'offers.not_found');
  return offer;
}

async function draftOf(tx: MerchantOffersTx, input: OfferInput): Promise<OfferDraft> {
  const draft = cleanOffer(input);
  if (!(await tx.triggerExists(draft.trigger))) throw new AppError('invalid', 'offers.trigger_invalid');
  for (const version of draft.versions) if (!(await tx.versionExists(version))) throw new AppError('invalid', 'offers.product_unknown');
  return draft;
}

export function createOffersService(deps: { readonly repository: OffersRepository; readonly clock?: Clock | undefined }): OffersService {
  const clock = deps.clock ?? systemClock;

  function asActor<T>(actor: Actor | undefined, scope: Scope, fn: (tx: MerchantOffersTx, at: Date) => Promise<T>): Promise<T> {
    const checked = requireScope(actor, actor?.storeId ?? '', scope);
    return deps.repository.inStore(checked.storeId, (tx) => fn(tx, clock.now()));
  }

  return {
    list: (actor) =>
      asActor(actor, 'read_marketing', async (tx) => {
        const reports: OfferReport[] = [];
        for (const offer of await tx.list()) {
          const counted = await tx.stats(offer.id);
          const versions = offer.versions.map((v) => counted.find((c) => c.code === v.code) ?? { code: v.code, shown: 0, accepted: 0, revenueMinor: '0' });
          reports.push({ offer, versions, verdict: verdict(versions) });
        }
        return reports;
      }),
    create: (actor, input) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        const id = newId();
        await tx.insert({ id, status: 'draft', ...(await draftOf(tx, input)) }, at);
        return { id };
      }),
    update: (actor, id, input) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        const offer = await found(tx, id);
        if (offer.status === 'active') throw new AppError('conflict', 'offers.pause_first');
        await tx.replace({ id, status: offer.status, ...(await draftOf(tx, input)) }, at);
      }),
    activate: (actor, id) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        await found(tx, id);
        if (!(await tx.setStatus(id, 'active', at))) throw new AppError('conflict', 'offers.trigger_taken');
      }),
    pause: (actor, id) =>
      asActor(actor, 'write_marketing', async (tx, at) => {
        await found(tx, id);
        await tx.setStatus(id, 'paused', at);
      }),
    remove: (actor, id) =>
      asActor(actor, 'write_marketing', async (tx) => {
        await found(tx, id);
        await tx.remove(id);
      }),
  };
}
