// The extraction workshop on E2B (spec §12.5, §5.4): the deployed counterpart of the Docker
// one (workshop.ts in this folder), with the same contract. A sandbox with NO internet
// access (E2B's `allowInternetAccess: false`, a deny of everything outbound), made from its
// own template (e2b/extract), holding no key and no door. A merchant's file is copied in,
// one program reads it, the result is copied out, and the sandbox is killed.
import { posix } from 'node:path';
import type { ExecOptions, ExecResult } from '../../domain/workshop.ts';
import { E2B_OWNER_METADATA } from '../workshop/e2b/provider.ts';
import type { E2bSdk } from '../workshop/e2b/port.ts';
import { E2bWorkshop } from '../workshop/e2b/workshop.ts';
import type { ExtractWorkshop, ExtractWorkshopFactory } from './workshop.ts';

export const E2B_EXTRACT_METADATA = 'arabfy_extract';

export interface E2bExtractOptions {
  readonly sdk: E2bSdk;
  /** The extraction template (e2b/extract). */
  readonly template: string;
  readonly owner?: string;
  readonly workDir?: string;
  readonly maxOutputBytes?: number;
  /** The sandbox ends by itself after this long. Default 10 minutes: far past the extraction's own wall time. */
  readonly lifetimeMs?: number;
  readonly graceMs?: number;
}

class E2bExtractWorkshop implements ExtractWorkshop {
  readonly id: string;
  private readonly inner: E2bWorkshop;
  private readonly workDir: string;

  constructor(inner: E2bWorkshop, workDir: string) {
    this.inner = inner;
    this.id = inner.id;
    this.workDir = workDir;
  }

  private inWorkDir(path: string): string {
    const full = posix.normalize(path);
    if (posix.dirname(full) !== this.workDir || posix.basename(full) === '') throw new Error(`extraction files live directly in ${this.workDir}: ${path}`);
    return full;
  }

  exec(argv: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    return this.inner.exec(argv, options);
  }

  writeFile(path: string, content: Uint8Array): Promise<void> {
    return Promise.resolve().then(() => this.inner.writeFile(this.inWorkDir(path), content));
  }

  readFile(path: string, maxBytes: number): Promise<Uint8Array> {
    return Promise.resolve().then(() => this.inner.readFile(this.inWorkDir(path), maxBytes));
  }

  kill(): Promise<void> {
    return this.inner.kill();
  }
}

export function createE2bExtractWorkshopFactory(options: E2bExtractOptions): ExtractWorkshopFactory {
  const owner = options.owner ?? 'arabfy';
  const workDir = options.workDir ?? '/work';
  const lifetimeMs = options.lifetimeMs ?? 10 * 60_000;
  const labels = { [E2B_EXTRACT_METADATA]: 'true', [E2B_OWNER_METADATA]: owner };

  return {
    async create(): Promise<ExtractWorkshop> {
      const box = await options.sdk.create({
        template: options.template,
        lifetimeMs,
        metadata: labels,
        env: { HOME: workDir, TMPDIR: '/tmp' },
        // The wall of this workshop: nothing goes out, and there is no door to come in by.
        internet: false,
        publicTraffic: false,
        denyOut: [],
      });
      return new E2bExtractWorkshop(
        new E2bWorkshop({ box, workDir, maxOutputBytes: options.maxOutputBytes ?? 1024 * 1024, maxExecMs: lifetimeMs, ...(options.graceMs === undefined ? {} : { graceMs: options.graceMs }) }),
        workDir,
      );
    },

    async sweep(): Promise<number> {
      const boxes = await options.sdk.list(labels);
      let removed = 0;
      for (const box of boxes) {
        if (box.metadata[E2B_EXTRACT_METADATA] !== 'true' || box.metadata[E2B_OWNER_METADATA] !== owner) continue;
        await options.sdk.kill(box.id);
        removed++;
      }
      return removed;
    },
  };
}
