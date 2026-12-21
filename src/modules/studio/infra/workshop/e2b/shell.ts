// The one shell line the E2B workshop runs per exec. E2B runs a command string, not an
// argv, so the argv is quoted word by word (nothing is ever interpreted by a shell) and
// put under `timeout`, which gives the program its own process group: one signal ends the
// program and everything it started, which the SDK's own kill (the one pid) cannot.

/** Single-quoted for a POSIX shell; a quote inside is closed, escaped, reopened. */
export function quote(value: string): string {
  if (value.includes('\0')) throw new Error('a NUL byte cannot be part of a command');
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** A foreground program under a wall-time limit: TERM at the limit, KILL two seconds later. */
export function timedCommand(argv: readonly string[], timeoutMs: number): string {
  if (argv.length === 0) throw new Error('exec needs a program to run');
  // Tenths of a second, so a limit of 700 ms is "0.7" and never a rounded float.
  const seconds = String(Math.max(1, Math.ceil(timeoutMs / 100)) / 10);
  return `exec timeout -s TERM -k 2 ${seconds} ${argv.map(quote).join(' ')}`;
}

/** A background program: no limit of its own, it ends with the box. */
export function plainCommand(argv: readonly string[]): string {
  if (argv.length === 0) throw new Error('exec needs a program to run');
  return `exec ${argv.map(quote).join(' ')}`;
}

/** `timeout` exits 124 when TERM ended the program and 137 when it needed KILL (a program the OOM killer ended says 137 too, so 137 counts only when the time was used up). */
export function wasTimedOut(exitCode: number | undefined, elapsedMs: number, timeoutMs: number): boolean {
  if (exitCode === 124) return true;
  return exitCode === 137 && elapsedMs >= timeoutMs - 250;
}

/** Kills a whole process group, as the leader's pid says. */
export function killGroupCommand(pid: number): string {
  if (!Number.isInteger(pid) || pid <= 1) throw new Error(`not a process group: ${String(pid)}`);
  return `kill -s KILL -- -${String(pid)} 2>/dev/null; true`;
}

/** `find` prints one record per entry without following links: type, size, path relative to the root. */
export const WALK_COMMAND = (root: string): string =>
  `[ -d ${quote(root)} ] && [ ! -L ${quote(root)} ] || { echo "not a directory" >&2; exit 3; }; ` +
  `find ${quote(root)} -mindepth 1 -printf '%y\\t%s\\t%P\\0'`;

export type WalkKind = 'file' | 'dir' | 'symlink' | 'other';

export function parseWalk(output: string): { path: string; kind: WalkKind; size: number }[] {
  const kinds: Readonly<Record<string, WalkKind>> = { f: 'file', d: 'dir', l: 'symlink' };
  return output
    .split('\0')
    .filter((record) => record !== '')
    .map((record) => {
      const [type = '', size = '0', ...rest] = record.split('\t');
      const kind = kinds[type] ?? 'other';
      return { path: rest.join('\t'), kind, size: kind === 'file' ? Number(size) : 0 };
    });
}
