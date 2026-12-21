// The workshop's two private listeners, mounted where the runner tells the engine to find them
// (DEFAULT_DOOR_PATHS). Kept apart from studio.ts so a test can build them with stand-ins.
import Fastify, { type FastifyInstance } from 'fastify';
import type { Relay } from '../modules/studio/application/relay/index.ts';
import type { ToolAudit, ToolDoor } from '../modules/studio/application/tools/index.ts';
import type { JobTokenVerifier } from '../modules/studio/domain/usage.ts';
import { relayRoutes } from '../modules/studio/http/relay-routes.ts';
import { toolsRoutes } from '../modules/studio/http/tools-routes.ts';
import { DEFAULT_DOOR_PATHS } from '../modules/studio/infra/runner/create-runner.ts';

export interface DoorAppsDeps {
  readonly relay: Relay;
  readonly verifier: JobTokenVerifier;
  readonly door: ToolDoor;
  readonly audit: ToolAudit;
}

export interface DoorApps {
  readonly relay: FastifyInstance;
  readonly tools: FastifyInstance;
}

export function doorApps(deps: DoorAppsDeps): DoorApps {
  const relay = Fastify({ logger: false });
  void relay.register(relayRoutes({ relay: deps.relay }), { prefix: DEFAULT_DOOR_PATHS.relay });
  const tools = Fastify({ logger: false });
  void tools.register(toolsRoutes({ verifier: deps.verifier, door: deps.door, audit: deps.audit }), { prefix: DEFAULT_DOOR_PATHS.tools });
  return { relay, tools };
}
