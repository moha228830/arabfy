// Who may touch a store's editor, and the studio behind it. A project is a store: anything
// that is not the caller's answers «no such project», the one sentence nobel gives for both.
import type { Actor, Principal } from '../../../kernel/actor.ts';
import * as words from '../domain/messages.ts';
import * as studioWords from '../domain/studio-messages.ts';
import type { CompatDeps } from './deps.ts';
import { idOf } from './input.ts';
import { Refusal } from './refusal.ts';
import type { CompatStudio } from './studio-port.ts';
import type { StoreSummary } from '../../stores/index.ts';

export async function actorOf(deps: CompatDeps, principal: Principal, rawId: string): Promise<Actor> {
  const id = idOf(rawId);
  const actor = id === undefined ? undefined : await deps.stores.actorIn(principal, id);
  if (actor === undefined) throw new Refusal(404, words.PROJECT_NOT_FOUND);
  return actor;
}

/** The studio, or the plain answer that it is off here (a deployment without the keys of the relay and the images). */
export function studioOf(deps: CompatDeps): CompatStudio {
  if (deps.studio === undefined) throw new Refusal(503, studioWords.STUDIO_OFF);
  return deps.studio;
}

export async function summaryOf(deps: CompatDeps, principal: Principal, storeId: string): Promise<StoreSummary> {
  const found = (await deps.stores.listMyStores(principal)).find((store) => store.id === storeId);
  if (found === undefined) throw new Refusal(404, words.PROJECT_NOT_FOUND);
  return found;
}
