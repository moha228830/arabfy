// Bringing the build engine up inside a workshop.
//
// Moved from nobel src/engines/dsh/launch.ts at 540d4b99. The shape is the
// same: one copy of the whole program per workshop, so the tenant boundary is
// the workshop's wall rather than anything inside the harness. What the
// platform decides here is deployment and nothing else:
//
//   - Which release: the one baked into the image (pin.ts), verified at launch.
//   - Where the model is: the overlay (overlay.ts), one route, the job's relay.
//   - Permissions: `danger-full-access`. The wall is the boundary; the approvals
//     dsh can still raise are answered by the session.
//   - Telemetry off.
//
// Differences from nobel: no install step (the image holds the package), no
// adoption of a running process (a workshop serves one run, or a stale dsh from
// the previous run is stopped first), a byte relay in front of dsh because dsh
// binds loopback only, and every command in argv form with the secrets only in
// the environment.
import type { EngineDoors } from '../../domain/engine.ts';
import type { Workshop } from '../../domain/workshop.ts';
import { renderDshPatch, type DshRoute } from './overlay.ts';
import {
  DSH_BIN,
  DSH_INSTALLED_MANIFEST,
  DSH_KEY_ENV,
  DSH_PORT,
  DSH_PUBLIC_PORT,
  DSH_VERSION,
  FORWARD_SCRIPT,
  TOOLS_TOKEN_ENV,
  TOOLS_URL_ENV,
  type EnginePaths,
} from './pin.ts';

/** The workshop's image is not the pinned one: no retry will change that. */
export class DshNotInstalled extends Error {
  constructor(wanted: string, found: string) {
    super(`dsh ${wanted} is not installed in this workshop (found ${found}): the image is not the pinned one`);
    this.name = 'DshNotInstalled';
  }
}

export interface DshLaunchOptions {
  /** Where the engine keeps its state in this workshop (derived from `$HOME`). */
  readonly paths: EnginePaths;
  /** Ends the wait for dsh's announcement as soon as it fires. */
  readonly signal?: AbortSignal;
  readonly themeRoot: string;
  readonly doors: EngineDoors;
  readonly route: DshRoute;
  readonly deadlineMs?: number;
  readonly pollMs?: number;
}

export interface DshServer {
  /** The url the platform reaches dsh on (the relay's port, from `Workshop.urlFor`). */
  readonly baseUrl: string;
  /** The launch token printed in the readiness line; exchanged for a cookie. */
  readonly token: string;
  /** Sent with every request to `baseUrl`: an E2B workshop answers only a request that carries its traffic token. */
  readonly headers?: Readonly<Record<string, string>>;
}

const DEFAULT_DEADLINE_MS = 120_000;
const DEFAULT_POLL_MS = 500;
const EXIT_WAIT_MS = 5_000;

/**
 * `dsh web: http://127.0.0.1:3080/?token=<43 base64url>`: printed once the whole
 * plugin tree has loaded and passed its startup audit, so its presence means
 * ready. The last one wins.
 */
const BANNER = /dsh web: http:\/\/(?:127\.0\.0\.1|localhost)(?::(\d{2,5}))?\/\?token=([A-Za-z0-9_-]+)/g;

export function detectDshBanner(log: string): { readonly port: number; readonly token: string } | undefined {
  let last: RegExpMatchArray | undefined;
  for (const match of log.matchAll(BANNER)) last = match;
  if (last === undefined) return undefined;
  return { port: last[1] === undefined ? 80 : Number(last[1]), token: last[2] ?? '' };
}

/** Single-quoted for a POSIX shell; a quote inside is closed, escaped, reopened. */
function sh(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Command-line patterns for `pgrep -f`. The leading `[/]` is load-bearing: the
 * shell running `pgrep` carries the pattern in its own command line, and a plain
 * path would find that shell every time. The bracket matches the path and not
 * the text of itself.
 */
const DSH_PROCESS = `[/]${DSH_BIN.slice(1)} web`;
const FORWARD_PROCESS = `[/]${FORWARD_SCRIPT.slice(1)}`;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

export async function launchDsh(workshop: Workshop, options: DshLaunchOptions): Promise<DshServer> {
  const { paths } = options;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  await ensureInstalled(workshop);
  await stopDsh(workshop, { hard: true });
  await workshop.exec(['mkdir', '-p', paths.stateDir, paths.dshHome]);
  await workshop.writeFile(paths.patch, renderDshPatch({ doors: options.doors, route: options.route }));
  await workshop.exec(['sh', '-c', `: > ${sh(paths.log)}`]);

  const baseUrl = await workshop.urlFor(DSH_PUBLIC_PORT);
  const authority = new URL(baseUrl).host;
  await workshop.exec(
    ['sh', '-c', `exec node ${sh(FORWARD_SCRIPT)} ${String(DSH_PUBLIC_PORT)} ${String(DSH_PORT)} >> ${sh(paths.forwardLog)} 2>&1`],
    { background: true },
  );
  await workshop.exec(
    [
      'sh',
      '-c',
      `exec ${sh(DSH_BIN)} web --patch ${sh(paths.patch)} --no-open --host 127.0.0.1 --port ${String(DSH_PORT)} ` +
        `--trusted-host ${sh(authority)} >> ${sh(paths.log)} 2>&1`,
    ],
    {
      background: true,
      cwd: options.themeRoot,
      // The only place a secret travels: dsh's own environment, never an argv or a file.
      env: {
        HOME: paths.home,
        DSH_HOME: paths.dshHome,
        [DSH_KEY_ENV]: options.doors.token,
        [TOOLS_TOKEN_ENV]: options.doors.token,
        [TOOLS_URL_ENV]: options.doors.toolsUrl,
        DSH_PERMISSION_MODE: 'danger-full-access',
        DSH_TELEMETRY_DISABLED: '1',
        NARB_DISABLE_NATIVE_CACHE: '1',
        NO_COLOR: '1',
      },
    },
  );

  const giveUpAt = Date.now() + (options.deadlineMs ?? DEFAULT_DEADLINE_MS);
  for (;;) {
    const log = await readLog(workshop, paths.log);
    const banner = detectDshBanner(log);
    if (banner !== undefined) return { baseUrl, token: banner.token, ...(workshop.reachHeaders === undefined ? {} : { headers: workshop.reachHeaders }) };
    if (options.signal?.aborted === true) throw new Error('stopped while dsh was starting');
    if (!(await alive(workshop, DSH_PROCESS))) throw new Error(`dsh exited before announcing itself: ${lastLines(log)}`);
    if (Date.now() + pollMs > giveUpAt) throw new Error(`dsh did not announce itself in time: ${lastLines(log)}`);
    await sleep(pollMs);
  }
}

/** Stops dsh and its relay and waits until they are gone, escalating to SIGKILL. */
export interface StopDshOptions {
  /** A stop order: kill at once, wait for nothing. The in-flight model request is cut at the relay anyway. */
  readonly hard?: boolean;
  readonly pollMs?: number;
  /** After a normal run: how long both get, together, to exit politely before the hard kill. */
  readonly exitWaitMs?: number;
}

/**
 * Ends dsh and its forwarder. Both are signalled in one command and waited for
 * together, so the worst case is one bounded wait, never one per process: a
 * stop must stay real within 20 s (spec 12.2 rule 5).
 */
export async function stopDsh(workshop: Workshop, options: StopDshOptions = {}): Promise<void> {
  const patterns = [DSH_PROCESS, FORWARD_PROCESS].map(sh).join(' ');
  const kill = (signal: '' | '-9 '): Promise<unknown> =>
    workshop.exec(['sh', '-c', `for p in ${patterns}; do pkill ${signal}-f "$p"; done; true`]);
  if (options.hard === true) {
    await kill('-9 ');
    return;
  }
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  await kill('');
  const giveUpAt = Date.now() + (options.exitWaitMs ?? EXIT_WAIT_MS);
  while ((await alive(workshop, DSH_PROCESS)) || (await alive(workshop, FORWARD_PROCESS))) {
    if (Date.now() > giveUpAt) {
      await kill('-9 ');
      return;
    }
    await sleep(pollMs);
  }
}

async function ensureInstalled(workshop: Workshop): Promise<void> {
  const probe = await workshop.exec(['node', '-e', 'process.stdout.write(require(process.argv[1]).version)', DSH_INSTALLED_MANIFEST]);
  const version = probe.stdout.trim();
  if (probe.exitCode !== 0 || version !== DSH_VERSION) throw new DshNotInstalled(DSH_VERSION, version === '' ? 'nothing' : version);
}

async function alive(workshop: Workshop, pattern: string): Promise<boolean> {
  const probe = await workshop.exec(['sh', '-c', `pgrep -f ${sh(pattern)} >/dev/null && echo up`]);
  return probe.stdout.includes('up');
}

async function readLog(workshop: Workshop, log: string): Promise<string> {
  return (await workshop.exec(['sh', '-c', `tail -c 65536 ${sh(log)} 2>/dev/null`])).stdout;
}

function lastLines(text: string): string {
  const lines = text.split('\n').map((line) => line.trim()).filter((line) => line !== '');
  return lines.slice(-5).join(' | ').slice(0, 600) || '(no output)';
}
