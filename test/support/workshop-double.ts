// A scripted `Workshop` for tests that need no container: files live in a map
// and `exec` answers from a handler the test supplies. It records every call,
// so a test can say what the engine did to the workshop and in which order.
// The real workshop is the provider's own (src/modules/studio/infra/workshop);
// engine-contract.test.ts uses that against the real image.
import { createHash } from 'node:crypto';
import type { ExecOptions, ExecResult, Workshop, WorkshopEntry } from '../../src/modules/studio/domain/workshop.ts';

export interface ExecCall {
  readonly argv: readonly string[];
  readonly options: ExecOptions;
}

export type ExecHandler = (call: ExecCall, workshop: ScriptedWorkshop) => ExecResult | undefined;

/** The probe the engine uses to learn the workshop's home. */
const HOME_PROBE = 'sh -c printf %s "$HOME"';

const OK: ExecResult = { exitCode: 0, stdout: '', stderr: '' };

export class ScriptedWorkshop implements Workshop {
  readonly id: string;
  readonly platformAddress = 'http://10.0.5.1';
  readonly files = new Map<string, string | Uint8Array>();
  readonly execs: ExecCall[] = [];
  readonly writes: string[] = [];
  killed = false;
  handler: ExecHandler;
  url = 'http://10.0.5.9:3081';
  /** What `$HOME` is in this workshop: the one writable place. */
  home = '/work';

  constructor(id = 'ws-double', handler: ExecHandler = () => undefined) {
    this.id = id;
    this.handler = handler;
  }

  exec(argv: readonly string[], options: ExecOptions = {}): Promise<ExecResult> {
    const call = { argv, options };
    this.execs.push(call);
    if (argv.join(' ') === HOME_PROBE) return Promise.resolve({ exitCode: 0, stdout: this.home, stderr: '' });
    // What the live preview asks (`find . -type f -exec sha256sum {} +`), answered from the map the way a real workshop answers it.
    if (argv[0] === 'find' && argv.includes('sha256sum')) return Promise.resolve({ exitCode: 0, stdout: this.hashes(options.cwd ?? '/'), stderr: '' });
    return Promise.resolve(this.handler(call, this) ?? OK);
  }
  private hashes(cwd: string): string {
    const prefix = cwd.endsWith('/') ? cwd : `${cwd}/`;
    return [...this.files]
      .filter(([path]) => path.startsWith(prefix))
      .map(([path, content]) => `${createHash('sha256').update(content).digest('hex')}  ./${path.slice(prefix.length)}`)
      .join('\n');
  }
  writeFile(path: string, content: string | Uint8Array): Promise<void> {
    this.files.set(path, content);
    this.writes.push(path);
    return Promise.resolve();
  }
  readFile(path: string, maxBytes: number): Promise<Uint8Array> {
    const content = this.files.get(path);
    if (content === undefined) return Promise.reject(new Error(`no such file: ${path}`));
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
    if (bytes.length > maxBytes) return Promise.reject(new Error(`file over ${String(maxBytes)} bytes: ${path}`));
    return Promise.resolve(bytes);
  }
  walk(root: string, maxEntries: number): Promise<readonly WorkshopEntry[]> {
    const prefix = root.endsWith('/') ? root : `${root}/`;
    const entries: WorkshopEntry[] = [];
    for (const [path, content] of this.files) {
      if (!path.startsWith(prefix)) continue;
      entries.push({ path: path.slice(prefix.length), kind: 'file', size: typeof content === 'string' ? content.length : content.length });
    }
    return Promise.resolve(entries.slice(0, maxEntries));
  }
  urlFor(_port: number): Promise<string> {
    return Promise.resolve(this.url);
  }
  kill(): Promise<void> {
    this.killed = true;
    return Promise.resolve();
  }
  text(path: string): string {
    const content = this.files.get(path);
    if (content === undefined) throw new Error(`no such file: ${path}`);
    return typeof content === 'string' ? content : new TextDecoder().decode(content);
  }
}
