// Spec 18.1 (OBS-1): a server without a request log is refused. Every Fastify server of the program is built by
// `buildServer` (src/kernel/http/build-server.ts), which gives it the request id and reports each request; so a call to
// Fastify anywhere else in src/ is a listener that writes no request line, and fails the build here.
import { readFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tokenize, type Token } from './lib/imports.ts';
import { listFiles } from './lib/walk.ts';

const BUILDER = 'src/kernel/http/build-server.ts';
const IMPORT_WORDS = new Set(['import', 'type', 'from', 'as', 'default']);

const isWord = (token: Token | undefined): token is Token => token?.kind === 'word';

/** The names this file can call Fastify by: everything its imports from `fastify` bring in, and the two usual spellings. */
function fastifyNames(tokens: readonly Token[]): Set<string> {
  const names = new Set(['Fastify', 'fastify']);
  tokens.forEach((token, at) => {
    if (token.kind !== 'string' || token.text !== 'fastify' || tokens[at - 1]?.text !== 'from') return;
    for (let back = at - 2; back >= 0 && tokens[back]?.text !== 'import'; back--) {
      const word = tokens[back];
      if (isWord(word) && !IMPORT_WORDS.has(word.text)) names.add(word.text);
    }
  });
  return names;
}

function callsOf(source: string): number[] {
  const tokens = tokenize(source);
  const names = fastifyNames(tokens);
  return tokens.flatMap((token, at) => {
    const called = isWord(token) && names.has(token.text) && tokens[at + 1]?.text === '(';
    return called && tokens[at - 1]?.text !== '.' ? [token.line] : [];
  });
}

export async function check(rootDir: string): Promise<string[]> {
  const problems: string[] = [];
  for (const file of await listFiles(join(rootDir, 'src'), ['.ts'])) {
    const path = relative(rootDir, file).split(sep).join('/');
    if (path === BUILDER) continue;
    for (const line of callsOf(await readFile(file, 'utf8'))) {
      problems.push(`${path}:${line} builds a Fastify server itself: use buildServer (${BUILDER}), which gives it the request id and the request line`);
    }
  }
  return problems;
}

export async function run(): Promise<string[]> {
  return check(fileURLToPath(new URL('../..', import.meta.url)));
}
