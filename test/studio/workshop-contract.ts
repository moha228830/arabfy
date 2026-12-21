// The workshop provider contract (spec §12.3, §5.4): what every implementation of the
// `WorkshopProvider` port does the same way, whatever it runs on. The Docker provider runs it
// against real containers (workshop-provider.test.ts); the E2B provider runs it against a local
// fake of the E2B SDK that runs real processes (e2b-provider.test.ts) and, when a key is given,
// against real E2B (e2b-smoke.test.ts). What is specific to one provider (container settings,
// networks, sandbox metadata) stays in that provider's own test.
import { afterEach, describe, expect, it } from 'vitest';
import type { CreateWorkshopOptions, ExecOptions, ExecResult, Workshop } from '../../src/modules/studio/domain/workshop.ts';

export interface ContractSubject {
  /** The writable work directory, where files go and processes start. */
  readonly workDir: string;
  /** The user id processes run as and files belong to, as `id -u` prints it. */
  readonly uid: string;
  /** What `urlFor(8123)` looks like. */
  readonly urlPattern: RegExp;
  create(over?: Partial<CreateWorkshopOptions>): Promise<Workshop>;
  /** Kills every workshop this subject made and not yet killed. */
  killAll(): Promise<void>;
  sweep(options?: { readonly olderThanMs?: number }): Promise<number>;
  /** A second owner of workshops on the same host or account: its workshops are not this subject's. */
  other(): ContractSubject;
  /** Is the workshop's machine still there? */
  exists(workshop: Workshop): Promise<boolean>;
}

const sh = (workshop: Workshop, script: string, options?: ExecOptions): Promise<ExecResult> => workshop.exec(['sh', '-c', script], options);
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const PROCESSES = 'for f in /proc/[0-9]*/cmdline; do tr "\\0" " " < "$f"; echo; done';

export function describeWorkshopContract(subject: ContractSubject): void {
  const { workDir: dir } = subject;
  afterEach(async () => {
    await subject.killAll();
  });

  describe('exec', () => {
    it('runs a program as the workshop user and returns stdout, stderr and the exit code', async () => {
      const ws = await subject.create();
      const ok = await ws.exec(['node', '-e', 'console.log("out"); console.error("err")']);
      expect(ok).toEqual({ exitCode: 0, stdout: 'out\n', stderr: 'err\n' });
      expect((await sh(ws, 'exit 7')).exitCode).toBe(7);
      expect((await sh(ws, 'id -u')).stdout.trim()).toBe(subject.uid);
      await ws.kill();
    });

    it('passes env (workshop and per call) and cwd, and does not use a shell for argv', async () => {
      const ws = await subject.create({ env: { DOOR_TOKEN: 'tok-1' } });
      const r = await ws.exec(['node', '-e', 'console.log(process.env.DOOR_TOKEN, process.env.EXTRA, process.cwd())'], { env: { EXTRA: 'x y' }, cwd: '/tmp' });
      expect(r.stdout.trim()).toBe('tok-1 x y /tmp');
      const literal = await ws.exec(['echo', '$HOME; echo injected']);
      expect(literal.stdout.trim()).toBe('$HOME; echo injected');
      const quote = await ws.exec(['echo', "it's", '"q"', '`id`']);
      expect(quote.stdout.trim()).toBe('it\'s "q" `id`');
      await ws.kill();
    });

    it('starts in the work directory, which is the home', async () => {
      const ws = await subject.create();
      expect((await ws.exec(['pwd'])).stdout.trim()).toBe(dir);
      expect((await sh(ws, 'printf %s "$HOME"')).stdout).toBe(dir);
      await ws.kill();
    });

    it('stops a program at the timeout, with everything it started', async () => {
      const ws = await subject.create();
      const started = Date.now();
      const r = await sh(ws, 'sleep 41 & sleep 42; echo never', { timeoutMs: 700 });
      expect(r.exitCode).toBeUndefined();
      expect(Date.now() - started).toBeLessThan(30_000); // well under the 40+ s the program would run: the stop worked
      await wait(300);
      expect((await sh(ws, PROCESSES)).stdout).not.toMatch(/sleep 4[12]/u);
      // The workshop still works afterwards.
      expect((await sh(ws, 'echo alive')).stdout.trim()).toBe('alive');
      await ws.kill();
    });

    it('stops a program when the signal aborts, and rejects', async () => {
      const ws = await subject.create();
      const controller = new AbortController();
      setTimeout(() => { controller.abort(); }, 400);
      const started = Date.now();
      await expect(sh(ws, 'sleep 43 & sleep 44', { signal: controller.signal })).rejects.toThrow(/abort/iu);
      expect(Date.now() - started).toBeLessThan(30_000);
      await wait(500);
      expect((await sh(ws, PROCESSES)).stdout).not.toMatch(/sleep 4[34]/u);
      await expect(sh(ws, 'true', { signal: AbortSignal.abort() })).rejects.toThrow();
      await ws.kill();
    });

    it('starts a background program and returns at once; the platform reaches its server', async () => {
      const ws = await subject.create();
      const server = 'require("http").createServer((q, s) => s.end("hello from the workshop")).listen(8123, "0.0.0.0")';
      const r = await ws.exec(['node', '-e', server], { background: true });
      expect(r.exitCode).toBeUndefined();
      const url = await ws.urlFor(8123);
      expect(url).toMatch(subject.urlPattern);
      let body = '';
      for (let attempt = 0; attempt < 40 && body === ''; attempt++) {
        body = await fetch(url, { headers: ws.reachHeaders ?? {} }).then((res) => res.text(), () => '');
        if (body === '') await wait(100);
      }
      expect(body).toBe('hello from the workshop');
      await ws.kill();
    });
  });

  describe('files', () => {
    it('writes and reads text, Arabic text and bytes, creating folders and replacing files', async () => {
      const ws = await subject.create();
      await ws.writeFile(`${dir}/a/b/c.txt`, 'مرحبا بالعالم');
      expect(new TextDecoder().decode(await ws.readFile(`${dir}/a/b/c.txt`, 100))).toBe('مرحبا بالعالم');
      const bytes = Uint8Array.from([0, 255, 1, 254, 10, 13]);
      await ws.writeFile(`${dir}/bin.dat`, bytes);
      expect(await ws.readFile(`${dir}/bin.dat`, 6)).toEqual(bytes);
      await ws.writeFile(`${dir}/bin.dat`, 'second');
      expect(new TextDecoder().decode(await ws.readFile(`${dir}/bin.dat`, 100))).toBe('second');
      await ws.writeFile(`${dir}/empty`, '');
      expect((await ws.readFile(`${dir}/empty`, 1)).byteLength).toBe(0);
      // Written files belong to the workshop's user, so a program there can change them.
      expect((await sh(ws, `echo more >> ${dir}/a/b/c.txt && stat -c %u ${dir}/a/b/c.txt`)).stdout.trim()).toBe(subject.uid);
      await ws.kill();
    });

    it('refuses to read more than maxBytes, and stops while reading', async () => {
      const ws = await subject.create();
      await ws.writeFile(`${dir}/f.txt`, 'x'.repeat(1000));
      expect((await ws.readFile(`${dir}/f.txt`, 1000)).byteLength).toBe(1000);
      await expect(ws.readFile(`${dir}/f.txt`, 999)).rejects.toThrow(/larger than 999/u);
      expect((await sh(ws, `head -c 30000000 /dev/zero > ${dir}/big`)).exitCode).toBe(0);
      await expect(ws.readFile(`${dir}/big`, 1000)).rejects.toThrow(/larger than 1000/u);
      await expect(ws.readFile(`${dir}/missing`, 10)).rejects.toThrow();
      await expect(ws.readFile(dir, 10)).rejects.toThrow(/not a regular file/u);
      await expect(ws.readFile('relative/path', 10)).rejects.toThrow(/absolute/u);
      await ws.kill();
    });

    it('does not read through a symlink: the link is not a regular file', async () => {
      const ws = await subject.create();
      await sh(ws, `ln -s /etc/passwd ${dir}/passwd-link`);
      await expect(ws.readFile(`${dir}/passwd-link`, 100_000)).rejects.toThrow();
      await ws.kill();
    });

    it('walks with lstat semantics: links are listed, never followed; entries are capped', async () => {
      const ws = await subject.create();
      const t = `${dir}/t`;
      await sh(ws, `mkdir -p ${t}/d/e && echo hi > ${t}/f.txt && echo hello > ${t}/d/e/g.txt && ln -s /etc ${t}/dirlink && ln -s f.txt ${t}/filelink && mkfifo ${t}/pipe`);
      const entries = await ws.walk(t, 100);
      const byPath = Object.fromEntries(entries.map((e) => [e.path, e]));
      expect(Object.keys(byPath).toSorted()).toEqual(['d', 'd/e', 'd/e/g.txt', 'dirlink', 'f.txt', 'filelink', 'pipe']);
      expect(byPath['f.txt']).toEqual({ path: 'f.txt', kind: 'file', size: 3 });
      expect(byPath['d']?.kind).toBe('dir');
      expect(byPath['dirlink']?.kind).toBe('symlink');
      expect(byPath['filelink']?.kind).toBe('symlink');
      expect(byPath['pipe']?.kind).toBe('other');
      await expect(ws.walk(t, 3)).rejects.toThrow(/more than 3 entries/u);
      await expect(ws.walk(`${t}/f.txt`, 10)).rejects.toThrow(/not a directory/u);
      await expect(ws.walk(`${t}/dirlink`, 10)).rejects.toThrow(/not a directory/u);
      await expect(ws.walk(`${dir}/missing`, 10)).rejects.toThrow();
      await ws.kill();
    });
  });

  describe('create, kill and the janitor', () => {
    it('refuses bad env names, and leaves nothing behind when it does', async () => {
      await expect(subject.create({ env: { 'A=B': 'x' } })).rejects.toThrow(/bad environment/u);
      expect(await subject.sweep()).toBe(0);
    });

    it('kills idempotently, and a killed workshop answers nothing', async () => {
      const ws = await subject.create();
      await ws.kill();
      await ws.kill();
      expect(await subject.exists(ws)).toBe(false);
      await expect(sh(ws, 'true')).rejects.toThrow(/killed/u);
      await expect(ws.readFile(`${dir}/x`, 1)).rejects.toThrow(/killed/u);
    });

    it('sweeps its own leftovers and nobody else’s', async () => {
      const other = subject.other();
      const a1 = await subject.create();
      const a2 = await subject.create();
      const b1 = await other.create();
      expect(await subject.sweep({ olderThanMs: 3_600_000 })).toBe(0);
      expect(await subject.sweep()).toBe(2);
      expect(await subject.exists(a1)).toBe(false);
      expect(await subject.exists(a2)).toBe(false);
      expect(await other.exists(b1)).toBe(true);
      expect(await other.sweep()).toBe(1);
      expect(await subject.sweep()).toBe(0);
      await other.killAll();
    });
  });
}
