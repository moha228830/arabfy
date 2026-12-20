// A server with only the compatibility routes, over the fakes of fakes.ts.
import type { Principal } from '../../src/kernel/actor.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import { compatRoutes, STREAM_TIMINGS } from '../../src/modules/compat/http/routes.ts';
import type { CompatDeps } from '../../src/modules/compat/index.ts';
import { ACCOUNT_A, createFixture, type Fixture } from '../support/http-fixture.ts';
import { createFakes, NOW, URLS, type Fakes } from './fakes.ts';
import { createStartFakes } from './start-fakes.ts';

export { CODES, NOW, URLS, createFakes, storeOf } from './fakes.ts';
export type { Call, Fakes } from './fakes.ts';

export interface Reply {
  readonly status: number;
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string | number | string[] | undefined>>;
  readonly text: string;
}

export interface Rig {
  readonly fx: Fixture;
  readonly fakes: Fakes;
  readonly deps: CompatDeps;
  /** A bearer token for the default account. */
  readonly token: string;
  request(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, options?: { body?: object | string; token?: string | null; headers?: Record<string, string> }): Promise<Reply>;
  close(): Promise<void>;
}

export async function createRig(principal: Principal = ACCOUNT_A): Promise<Rig> {
  const fakes = createFakes();
  const deps: CompatDeps = { identity: fakes.identity, stores: fakes.stores, clock: createFixedClock(NOW), urls: URLS };
  const fx = await createFixture({ bare: true, extra: [compatRoutes(deps, STREAM_TIMINGS, createStartFakes({ authenticate: () => Promise.resolve(undefined) }, []).deps)] });
  const token = fx.login(principal);
  return {
    fx,
    fakes,
    deps,
    token,
    async request(method, url, options = {}) {
      const bearer = options.token === undefined ? token : options.token;
      const response = await fx.server.app.inject({
        method,
        url,
        headers: { ...(bearer === null ? {} : { authorization: `Bearer ${bearer}` }), ...options.headers },
        ...(options.body === undefined ? {} : { payload: options.body }),
      });
      let body: unknown;
      try {
        body = response.body === '' ? undefined : JSON.parse(response.body);
      } catch {
        body = undefined;
      }
      return { status: response.statusCode, body, headers: response.headers, text: response.body };
    },
    close: () => fx.server.close(),
  };
}

/** The `error` field of an `{ error }` body, or undefined. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** One field of an answer's body, or undefined when the body is not an object. */
export function field(body: unknown, key: string): unknown {
  return isRecord(body) ? body[key] : undefined;
}

/** The objects of an answer's array field (anything else in it is left out). */
export function objectsOf(body: unknown, key: string): Record<string, unknown>[] {
  const value = field(body, key);
  return Array.isArray(value) ? value.filter(isRecord) : [];
}

export function errorOf(reply: Reply): unknown {
  const body = reply.body;
  return typeof body === 'object' && body !== null && !Array.isArray(body) ? Reflect.get(body, 'error') : undefined;
}
