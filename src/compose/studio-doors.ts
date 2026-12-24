// The workshop's two private listeners, mounted where the runner tells the engine to find them
// (DEFAULT_DOOR_PATHS). Kept apart from studio.ts so a test can build them with stand-ins.
import type { FastifyInstance } from 'fastify';
import { buildServer } from '../kernel/http/build-server.ts';
import type { RequestTelemetry } from '../kernel/http/request-telemetry.ts';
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
  readonly telemetry?: RequestTelemetry;
}

export interface DoorApps {
  readonly relay: FastifyInstance;
  readonly tools: FastifyInstance;
}

export function doorApps(deps: DoorAppsDeps): DoorApps {
  const telemetry = deps.telemetry === undefined ? {} : { telemetry: deps.telemetry };
  const relay = buildServer({ listener: 'relay', ...telemetry });
  void relay.register(relayRoutes({ relay: deps.relay }), { prefix: DEFAULT_DOOR_PATHS.relay });
  const tools = buildServer({ listener: 'tools', ...telemetry });
  void tools.register(toolsRoutes({ verifier: deps.verifier, door: deps.door, audit: deps.audit }), { prefix: DEFAULT_DOOR_PATHS.tools });
  return { relay, tools };
}
