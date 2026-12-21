// What the E2B workshop provider needs of the E2B SDK, and nothing more (spec §5.4).
// The provider is written against this narrow port, never against the SDK: the real
// adapter (sdk.ts) is the only file that imports `e2b`, and tests give the provider a
// local fake. So the provider's logic (limits, kill, the janitor, no secrets) is tested
// without the network, and a change of the SDK touches one file.

export interface BoxRunOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  /** Start and return at once; the process keeps running in the box. */
  readonly background?: boolean;
  /** The SDK's own deadline for the command, a backstop behind the program's `timeout` wrapper. 0 = none. */
  readonly deadlineMs: number;
  /** At most this many bytes of each stream are kept; the rest is dropped with a note. */
  readonly maxOutputBytes: number;
  /** Told the process id as soon as there is one, so a caller can kill its whole group. */
  readonly onPid?: (pid: number) => void;
  readonly signal?: AbortSignal;
}

export interface BoxRunResult {
  /** undefined: still running (background), or the SDK's deadline cut it off. */
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
  /** The SDK's own deadline fired. */
  readonly deadlineHit: boolean;
}

/** One sandbox. Every call is an SDK call that may fail with the SDK's own error. */
export interface E2bBox {
  readonly id: string;
  /** The token the platform sends to reach a port of this box (its traffic is not public). */
  readonly trafficToken: string | undefined;
  /** Never throws for a non-zero exit: that is the result. */
  run(command: string, options: BoxRunOptions): Promise<BoxRunResult>;
  readFile(path: string): Promise<Uint8Array>;
  writeFile(path: string, bytes: Uint8Array): Promise<void>;
  /** The https url that reaches a port inside the box. */
  urlFor(port: number): string;
  /** Idempotent: a box that is already gone is not an error. */
  kill(): Promise<void>;
}

export interface BoxCreateOptions {
  readonly template: string;
  /** The box dies by itself after this long: the backstop behind every kill. */
  readonly lifetimeMs: number;
  /** Labels of this program's boxes: the janitor finds them by these and nothing else. */
  readonly metadata: Readonly<Record<string, string>>;
  /** Environment of every process in the box. Never a provider key. */
  readonly env: Readonly<Record<string, string>>;
  /** false: no way out to the internet at all (the extraction workshop). */
  readonly internet: boolean;
  /** false: the box's own ports answer only a request that carries its traffic token. */
  readonly publicTraffic: false;
  /** Address ranges the box may not reach even with the internet open. */
  readonly denyOut: readonly string[];
}

export interface BoxSummary {
  readonly id: string;
  readonly startedAt: Date;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface E2bSdk {
  create(options: BoxCreateOptions): Promise<E2bBox>;
  /** Boxes (running or paused) whose metadata holds all of `metadata`. */
  list(metadata: Readonly<Record<string, string>>): Promise<readonly BoxSummary[]>;
  /** A box that is not there is not an error. */
  kill(id: string): Promise<void>;
}
