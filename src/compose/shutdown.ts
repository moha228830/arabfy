// How the program leaves on SIGTERM or SIGINT (spec 18.1, SCL-9). In order:
//   1. `/readyz` turns 503 at once, so the balancer stops sending new requests;
//   2. the listeners stay open for the drain delay, long enough for the balancer to notice;
//   3. the application stops: requests in flight finish, the listeners close, the jobs halt, the pools end;
//   4. the process exits.
// A timer started at the signal leaves by force when all that takes longer than the deadline, whatever is hanging.
export interface Drain {
  isDraining(): boolean;
  begin(): void;
}

/** The flag the readiness check reads; set once, never cleared. */
export function createDrain(): Drain {
  let draining = false;
  return {
    isDraining: () => draining,
    begin() {
      draining = true;
    },
  };
}

export interface Stoppable {
  /** Makes the readiness check answer 503. */
  beginDrain(): void;
  /** Finishes what is in flight and closes everything. */
  stop(): Promise<void>;
}

export interface ShutdownOptions {
  /** The running application, or its start still in progress: a signal during start-up stops it the orderly way. */
  readonly app: Stoppable | Promise<Stoppable>;
  readonly drainMs: number;
  readonly forceExitMs: number;
  readonly exit: (code: number) => void;
  readonly log: (event: string, fields: Readonly<Record<string, unknown>>) => void;
}

/** Returns the signal handler. Only the first signal acts. */
export function createShutdown(options: ShutdownOptions): (signal: string) => void {
  let begun = false;
  const leave = (): Promise<void> => Promise.resolve(options.app).then(async (app) => {
    app.beginDrain();
    await new Promise((resolve) => setTimeout(resolve, options.drainMs));
    await app.stop();
  });
  return (signal) => {
    if (begun) return;
    begun = true;
    options.log('stopping', { signal });
    const deadline = setTimeout(() => {
      options.log('stop.forced', { afterMs: options.forceExitMs });
      options.exit(1);
    }, options.forceExitMs);
    deadline.unref();
    leave().then(
      () => {
        clearTimeout(deadline);
        options.exit(0);
      },
      (error: unknown) => {
        clearTimeout(deadline);
        options.log('stop.failed', { error: error instanceof Error ? error.name : 'unknown' });
        options.exit(1);
      },
    );
  };
}
