// Everything the program writes to its standard output and error while a test runs, whatever way it writes it: the
// program's own JSON lines go through `process.stdout.write`, the HTTP server's logger (pino) writes to the
// descriptor with `fs.writeSync`. Both are caught, so a test sees what a log shipper would.
import fs from 'node:fs';

export interface LogCapture {
  /** Every line written since the capture began. */
  lines(): readonly string[];
  /** All of it as one text. */
  text(): string;
  stop(): void;
}

function textOf(chunk: unknown): string {
  if (typeof chunk === 'string') return chunk;
  return chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : '';
}

export function captureLogs(): LogCapture {
  const written: string[] = [];
  const originals = new Map<string, { readonly owner: object; readonly name: string; readonly original: unknown }>();
  /** Puts `wrap(original)` where the function was, remembering how to put it back. */
  const tap = (owner: object, name: string, wrap: (original: (...args: unknown[]) => unknown) => (...args: unknown[]) => unknown): void => {
    const original: unknown = Reflect.get(owner, name);
    if (typeof original !== 'function') throw new Error(`${name} is not a function`);
    originals.set(name + String(originals.size), { owner, name, original });
    Reflect.set(owner, name, wrap((...args) => Reflect.apply(original, owner, args)));
  };
  tap(process.stdout, 'write', (original) => (chunk, ...rest) => {
    written.push(textOf(chunk));
    return original(chunk, ...rest);
  });
  tap(process.stderr, 'write', (original) => (chunk, ...rest) => {
    written.push(textOf(chunk));
    return original(chunk, ...rest);
  });
  tap(fs, 'writeSync', (original) => (fd, ...rest) => {
    if (fd === 1 || fd === 2) written.push(textOf(rest[0]));
    return original(fd, ...rest);
  });
  return {
    lines: () => written.join('').split('\n').filter((line) => line !== ''),
    text: () => written.join(''),
    stop() {
      for (const { owner, name, original } of originals.values()) Reflect.set(owner, name, original);
      originals.clear();
    },
  };
}
