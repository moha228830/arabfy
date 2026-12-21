// The workshop (spec §12.3), as a port: an isolated container the build engine
// works in. Implementations: a local Docker container (m2) and E2B (m8). Every
// implementation passes the same contract test.
//
// The security boundary is the container wall, never the engine's settings: no
// keys, no shopper data, no database, and no network except the two doors the
// platform opens (the model relay and the tool door). Each workshop has its own
// network that only it and the platform join, so one workshop can never reach
// another (one merchant's build never reaches another's).

export interface WorkshopLimits {
  readonly memoryMb: number;
  readonly cpus: number;
  readonly pids: number;
  readonly diskMb: number;
}

export const DEFAULT_WORKSHOP_LIMITS: WorkshopLimits = { memoryMb: 2048, cpus: 1, pids: 512, diskMb: 2048 };

export interface CreateWorkshopOptions {
  readonly jobId: string;
  readonly storeId: string;
  /** Environment for processes in the workshop. Never a provider key: only job-scoped door tokens. */
  readonly env: Readonly<Record<string, string>>;
  readonly limits?: WorkshopLimits;
}

export interface ExecOptions {
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
  /** Start and return at once; the process keeps running in the workshop. */
  readonly background?: boolean;
  readonly signal?: AbortSignal;
}

export interface ExecResult {
  readonly exitCode: number | undefined;
  readonly stdout: string;
  readonly stderr: string;
}

/** One entry when walking a directory, without following links (lstat semantics). */
export interface WorkshopEntry {
  /** Relative to the walked root, forward slashes. */
  readonly path: string;
  readonly kind: 'file' | 'dir' | 'symlink' | 'other';
  readonly size: number;
}

export interface Workshop {
  readonly id: string;
  /** Run a program (argv form, no shell unless argv says so) as the workshop's non-root user. */
  exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  writeFile(path: string, content: string | Uint8Array): Promise<void>;
  /** Reads at most maxBytes; longer content is an error, not a truncation. */
  readFile(path: string, maxBytes: number): Promise<Uint8Array>;
  /** Walks a directory without following symlinks, up to maxEntries. */
  walk(root: string, maxEntries: number): Promise<readonly WorkshopEntry[]>;
  /** The URL the platform uses to reach a port inside the workshop (the engine's own server). */
  urlFor(port: number): Promise<string>;
  /**
   * How THIS workshop reaches the platform's doors (relay and tool door), e.g.
   * "http://10.0.5.2". The platform's address on this workshop's own network.
   */
  readonly platformAddress: string;
  /**
   * Set when the workshop is not on a private network with the platform (E2B): the
   * FULL urls of the platform's two doors as this workshop reaches them, over the
   * public internet and behind the job token. They replace `platformAddress` plus
   * the listener ports.
   */
  readonly doors?: { readonly relayUrl: string; readonly toolsUrl: string };
  /** Headers the platform sends with every request to `urlFor(port)` (E2B's traffic access token). */
  readonly reachHeaders?: Readonly<Record<string, string>>;
  /** Destroys the workshop and everything in it. Idempotent. */
  kill(): Promise<void>;
}

export interface WorkshopProvider {
  readonly name: string;
  create(options: CreateWorkshopOptions): Promise<Workshop>;
}
