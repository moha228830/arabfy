// Opens every listener of the program once the binding rule holds for all of
// them, and closes them together. Nothing is opened when any plan breaks the rule.
import type { FastifyInstance } from 'fastify';
import { checkBindings, type BindingConfig, type ListenerPlan } from './binding.ts';

export interface Listener {
  readonly plan: ListenerPlan;
  readonly app: FastifyInstance;
}

export interface BoundAddress {
  readonly name: string;
  readonly address: string;
  readonly port: number;
}

export interface RunningListeners {
  addresses(): readonly BoundAddress[];
  /** Closes the named listeners (all when none are named): each stops accepting and waits for its requests in flight. */
  close(names?: readonly string[]): Promise<void>;
}

/**
 * Stops accepting, lets the requests in flight finish, and ends each connection as soon as it is idle: a keep-alive
 * connection that goes idle after the close began would otherwise hold the close open until its timeout.
 */
async function closeWhenIdle(app: FastifyInstance): Promise<void> {
  const closing = app.close();
  const sweep = setInterval(() => app.server.closeIdleConnections(), 50);
  try {
    await closing;
  } finally {
    clearInterval(sweep);
  }
}

export async function listenAll(listeners: readonly Listener[], config: BindingConfig): Promise<RunningListeners> {
  checkBindings(
    listeners.map((l) => l.plan),
    config,
  );
  const opened: Listener[] = [];
  const bound: BoundAddress[] = [];
  try {
    for (const listener of listeners) {
      await listener.app.listen({ host: listener.plan.host, port: listener.plan.port });
      opened.push(listener);
      const address = listener.app.server.address();
      if (address === null || typeof address === 'string') throw new Error(`${listener.plan.name}: no TCP address after listen`);
      bound.push({ name: listener.plan.name, address: address.address, port: address.port });
    }
  } catch (error) {
    await Promise.allSettled(opened.map((l) => l.app.close()));
    throw error;
  }
  return {
    addresses: () => bound,
    async close(names) {
      const closing = names === undefined ? listeners : listeners.filter((l) => names.includes(l.plan.name));
      await Promise.allSettled(closing.map((l) => closeWhenIdle(l.app)));
    },
  };
}
