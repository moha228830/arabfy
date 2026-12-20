// Who may open the live stream of a project (spec 8, 13.3): the one who holds a ticket the identity
// module gave out for this session, which works once and for 60 seconds. The route is public at the
// kernel (an `EventSource` cannot send a header), so the ticket is redeemed here, and the project is
// checked the way every other project route checks it.
import type { Principal } from '../../../kernel/actor.ts';
import * as words from '../domain/messages.ts';
import * as studioWords from '../domain/studio-messages.ts';
import type { CompatDeps } from './deps.ts';
import { idOf } from './input.ts';
import { Refusal } from './refusal.ts';
import type { CompatStudio } from './studio-port.ts';

const SESSION_ENDED = 401;
const NOT_FOUND = 404;
const STUDIO_OFF = 503;

export interface StreamAccess {
  readonly principal: Principal;
  readonly storeId: string;
  readonly studio: CompatStudio;
}

export async function streamAccess(deps: CompatDeps, ticket: string | undefined, rawId: string): Promise<StreamAccess> {
  if (ticket === undefined || ticket === '') throw new Refusal(SESSION_ENDED, studioWords.STREAM_TICKET_MISSING);
  const principal = await deps.identity.redeemStreamTicket(ticket);
  if (principal === undefined) throw new Refusal(SESSION_ENDED, studioWords.STREAM_TICKET_MISSING);
  const id = idOf(rawId);
  const actor = id === undefined ? undefined : await deps.stores.actorIn(principal, id);
  if (actor === undefined) throw new Refusal(NOT_FOUND, words.PROJECT_NOT_FOUND);
  if (deps.studio === undefined) throw new Refusal(STUDIO_OFF, studioWords.STUDIO_OFF);
  return { principal, storeId: actor.storeId, studio: deps.studio };
}
