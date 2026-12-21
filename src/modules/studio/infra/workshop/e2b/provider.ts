// The E2B workshop provider (spec §5.4): one E2B sandbox per workshop, the deployed
// counterpart of the Docker provider, behind the same port and the same contract test.
//
// What is different from Docker, and why it is safe:
//   - The sandbox is on the internet, not on a private network. It reaches the platform's
//     two doors at a public https address (`publicBaseUrl`), and every call there is
//     refused without a live job token (the workshop gateway, http/workshop-gateway.ts).
//   - The sandbox's own ports are not public: they answer only a request carrying its
//     traffic token, which the workshop hands to the platform (`reachHeaders`).
//   - The private address ranges are denied outbound, so the sandbox cannot reach the
//     host's networks even if E2B ever put it on a shared one.
//   - Memory, CPU and disk are the TEMPLATE's (E2B sets them when the template is built,
//     not per sandbox), so the per-workshop limits are validated and the rest is the
//     template's. What this provider enforces itself: the time of every exec, the bytes of
//     every output, and the sandbox's lifetime (it dies by itself, whatever else fails).
//   - No secret is placed in the sandbox: the environment is the caller's `env` (job
//     tokens only) and the model key lives in the relay.
import { randomBytes } from 'node:crypto';
import { DEFAULT_WORKSHOP_LIMITS } from '../../../domain/workshop.ts';
import type { CreateWorkshopOptions, Workshop, WorkshopLimits, WorkshopProvider } from '../../../domain/workshop.ts';
import type { E2bSdk } from './port.ts';
import { E2bWorkshop } from './workshop.ts';

export const E2B_WORKSHOP_METADATA = 'arabfy_workshop';
export const E2B_OWNER_METADATA = 'arabfy_owner';

/** Private and link-local ranges the sandbox may not reach (the ones Sawiha measured to be safe to deny). */
export const PRIVATE_EGRESS_DENY: readonly string[] = [
  '169.254.0.0/16',
  '10.0.0.0/8',
  '172.16.0.0/12',
  '192.168.0.0/16',
  '127.0.0.0/8',
  '::1/128',
  'fd00::/8',
  'fe80::/10',
];

export interface E2bWorkshopProviderOptions {
  readonly sdk: E2bSdk;
  /** The E2B template id or name of the build workshop (e2b/workshop). */
  readonly template: string;
  /** The platform's public https address the sandbox reaches the doors at, e.g. "https://arabfy.example". */
  readonly publicBaseUrl: string;
  /** Labels every sandbox with this owner; the janitor removes only its own. */
  readonly owner?: string;
  readonly workDir?: string;
  readonly defaultLimits?: WorkshopLimits;
  readonly maxOutputBytes?: number;
  /** A sandbox ends by itself after this long, even if nothing kills it. Default 40 minutes (a job's work limit and its waits). */
  readonly lifetimeMs?: number;
  /** For tests: the SDK deadline's grace beyond a program's own limit. */
  readonly graceMs?: number;
  readonly now?: () => number;
}

export interface E2bSweepOptions {
  /** Only sandboxes older than this. Default: all of them. */
  readonly olderThanMs?: number;
}

export interface E2bWorkshopProvider extends WorkshopProvider {
  readonly workDir: string;
  /** The janitor: kills this owner's leftover workshops, and no one else's. Returns how many. */
  sweep(options?: E2bSweepOptions): Promise<number>;
}

const DEFAULT_LIFETIME_MS = 40 * 60_000;

function limitsOf(limits: WorkshopLimits): void {
  const ok = [limits.memoryMb, limits.cpus, limits.pids, limits.diskMb].every((n) => Number.isFinite(n) && n > 0);
  if (!ok) throw new Error('workshop limits must all be positive');
}

function envOf(env: Readonly<Record<string, string>>): Record<string, string> {
  for (const key of Object.keys(env)) {
    if (key === '' || key.includes('=') || key.includes('\0')) throw new Error(`bad environment variable name "${key}"`);
  }
  return { ...env };
}

/** The base without a trailing slash, https only (a job token goes over it). */
export function publicBase(url: string): string {
  const parsed = new URL(url);
  const local = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !local) throw new Error(`the public workshop address must be https: ${url}`);
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/u, '')}`;
}

/** Where the sandbox reaches the relay and the tool door. The one place these paths are written for the workshop. */
export function doorsAt(base: string): { readonly relayUrl: string; readonly toolsUrl: string } {
  return { relayUrl: `${base}/_workshop/relay/v1`, toolsUrl: `${base}/_workshop/tools` };
}

export function createE2bWorkshopProvider(options: E2bWorkshopProviderOptions): E2bWorkshopProvider {
  const owner = options.owner ?? 'arabfy';
  const workDir = options.workDir ?? '/work';
  const base = publicBase(options.publicBaseUrl);
  const defaults = options.defaultLimits ?? DEFAULT_WORKSHOP_LIMITS;
  const lifetimeMs = options.lifetimeMs ?? DEFAULT_LIFETIME_MS;
  const now = options.now ?? Date.now;
  const labels = { [E2B_WORKSHOP_METADATA]: 'true', [E2B_OWNER_METADATA]: owner };

  return {
    name: 'e2b',
    workDir,

    async create(create: CreateWorkshopOptions): Promise<Workshop> {
      limitsOf(create.limits ?? defaults);
      const env = envOf(create.env);
      const box = await options.sdk.create({
        template: options.template,
        lifetimeMs,
        metadata: { ...labels, arabfy_job: create.jobId, arabfy_store: create.storeId, arabfy_run: randomBytes(4).toString('hex') },
        env: { HOME: workDir, TMPDIR: '/tmp', ...env },
        internet: true,
        publicTraffic: false,
        denyOut: PRIVATE_EGRESS_DENY,
      });
      return new E2bWorkshop({
        box,
        workDir,
        maxOutputBytes: options.maxOutputBytes ?? 10 * 1024 * 1024,
        maxExecMs: lifetimeMs,
        platformAddress: base,
        doors: doorsAt(base),
        ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }),
      });
    },

    async sweep(sweepOptions: E2bSweepOptions = {}): Promise<number> {
      const cutoff = now() - (sweepOptions.olderThanMs ?? 0);
      // Asked by label, and checked again here: a listing that ignored the filter must not cost anyone else a sandbox.
      const boxes = await options.sdk.list(labels);
      let removed = 0;
      for (const box of boxes) {
        const mine = box.metadata[E2B_WORKSHOP_METADATA] === 'true' && box.metadata[E2B_OWNER_METADATA] === owner;
        if (!mine || box.startedAt.getTime() > cutoff) continue;
        await options.sdk.kill(box.id);
        removed++;
      }
      return removed;
    },
  };
}
