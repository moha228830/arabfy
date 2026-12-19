// Pulling a theme out of a workshop (spec §12.3). The workshop is untrusted:
// whatever the build engine, or a hostile prompt, left in it is only read here
// and only what the theme contract allows is kept. Everything else is ignored
// and listed, so the merchant's build reports what was dropped and why.
import { posix } from 'node:path';
import type { Workshop } from '../../domain/workshop.ts';

/** What the first bytes of a binary file say it is (same values the gate reads). */
export type BinarySniff = 'png' | 'jpeg' | 'webp' | 'avif' | 'woff2' | 'svg' | 'unknown';

/** The theme contract numbers pull needs, handed in by the caller (the themes module owns them). */
export interface PullPolicy {
  /** Top-level folders and the extensions allowed in each. */
  readonly folders: Readonly<Record<string, readonly string[]>>;
  readonly limits: {
    readonly textFileBytes: number;
    readonly imageFileBytes: number;
    readonly themeBytes: number;
    readonly fileCount: number;
  };
  /** The required template names; any other `templates/<name>.json` is an extra template. */
  readonly requiredTemplates: readonly string[];
  /** Extensions decoded as text; every other allowed extension is a binary. Default: liquid, json, css, js. */
  readonly textExtensions?: readonly string[];
  /** Most entries the walk may return before the pull fails. Default 20000. */
  readonly maxEntries?: number;
}

export type IgnoredReason =
  | 'symlink'
  | 'special_file'
  | 'bad_path'
  | 'outside_contract'
  | 'extension'
  | 'too_large'
  | 'total_size'
  | 'too_many_files'
  | 'case_collision'
  | 'invalid_utf8'
  | 'unreadable';

export interface IgnoredEntry {
  readonly path: string;
  readonly reason: IgnoredReason;
  readonly detail: string;
}

/** A GateInput-shaped theme, plus the binary contents to store and what was dropped. */
export interface PulledTheme {
  readonly files: Readonly<Record<string, string>>;
  readonly binaries: Readonly<Record<string, { readonly bytes: number; readonly sniff: BinarySniff }>>;
  readonly symlinks: readonly string[];
  readonly extraTemplates: readonly string[];
  readonly binaryContents: Readonly<Record<string, Uint8Array>>;
  readonly ignored: readonly IgnoredEntry[];
}

const DEFAULT_TEXT = ['.liquid', '.json', '.css', '.js'];

/** What the first bytes say a file is, whatever its name says. */
export function sniffBinary(bytes: Uint8Array): BinarySniff {
  const latin = (from: number, to: number): string => Buffer.from(bytes.subarray(from, to)).toString('latin1');
  if (latin(0, 8) === '\x89PNG\r\n\x1a\n') return 'png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (latin(0, 4) === 'RIFF' && latin(8, 12) === 'WEBP') return 'webp';
  if (latin(4, 12) === 'ftypavif') return 'avif';
  if (latin(0, 4) === 'wOF2') return 'woff2';
  if (/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(Buffer.from(bytes.subarray(0, 512)).toString('utf8'))) return 'svg';
  return 'unknown';
}

function hasForbiddenCharacter(path: string): boolean {
  for (const char of path) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f || char === '\\') return true;
  }
  return false;
}

/** Why a path cannot be a theme file path, or undefined when it can. */
export function pathProblem(path: string): string | undefined {
  if (path === '') return 'the path is empty';
  if (path.startsWith('/')) return 'the path is absolute';
  if (hasForbiddenCharacter(path)) return 'the path has a backslash or a control character';
  for (const segment of path.split('/')) {
    if (segment === '' || segment === '.' || segment === '..') return `the path has the segment "${segment}"`;
  }
  return undefined;
}

interface Candidate {
  readonly path: string;
  readonly size: number;
  readonly extension: string;
  readonly isText: boolean;
  readonly limit: number;
}

const collator = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export async function pullTheme(workshop: Workshop, root: string, policy: PullPolicy): Promise<PulledTheme> {
  const textExtensions = new Set(policy.textExtensions ?? DEFAULT_TEXT);
  const ignored: IgnoredEntry[] = [];
  const symlinks: string[] = [];
  const ignore = (path: string, reason: IgnoredReason, detail: string): void => {
    ignored.push({ path, reason, detail });
  };

  const entries = await workshop.walk(root, policy.maxEntries ?? 20_000);
  const eligible: Candidate[] = [];
  for (const entry of entries) {
    if (entry.kind === 'dir') continue;
    const problem = pathProblem(entry.path);
    if (problem !== undefined) {
      ignore(entry.path, 'bad_path', problem);
      continue;
    }
    const folder = entry.path.split('/')[0] ?? '';
    const inContract = Object.hasOwn(policy.folders, folder);
    if (entry.kind === 'symlink') {
      if (inContract) symlinks.push(entry.path);
      ignore(entry.path, 'symlink', 'symbolic links are never followed');
      continue;
    }
    if (entry.kind === 'other') {
      ignore(entry.path, 'special_file', 'only regular files are pulled');
      continue;
    }
    const allowed = inContract && entry.path.includes('/') ? policy.folders[folder] : undefined;
    if (allowed === undefined) {
      ignore(entry.path, 'outside_contract', 'not in a theme folder');
      continue;
    }
    const extension = posix.extname(entry.path);
    if (!allowed.includes(extension)) {
      ignore(entry.path, 'extension', `"${extension}" is not allowed in ${folder}/`);
      continue;
    }
    const isText = textExtensions.has(extension);
    const limit = isText ? policy.limits.textFileBytes : policy.limits.imageFileBytes;
    if (entry.size > limit) {
      ignore(entry.path, 'too_large', `${entry.size} bytes is over the ${limit} byte limit`);
      continue;
    }
    eligible.push({ path: entry.path, size: entry.size, extension, isText, limit });
  }

  // Names that differ only by case or Unicode form are the same file on a
  // case-insensitive store, so neither of a colliding pair is trusted.
  const groups = new Map<string, Candidate[]>();
  for (const candidate of eligible) {
    const key = candidate.path.normalize('NFKC').toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), candidate]);
  }
  const kept: Candidate[] = [];
  for (const group of groups.values()) {
    if (group.length === 1 && group[0] !== undefined) kept.push(group[0]);
    else for (const member of group) ignore(member.path, 'case_collision', `collides with ${group.length - 1} other name(s) that differ only in case or Unicode form`);
  }
  kept.sort((a, b) => collator(a.path, b.path));

  const files: Record<string, string> = {};
  const binaries: Record<string, { bytes: number; sniff: BinarySniff }> = {};
  const binaryContents: Record<string, Uint8Array> = {};
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let total = 0;
  let count = 0;
  for (const candidate of kept) {
    if (count >= policy.limits.fileCount) {
      ignore(candidate.path, 'too_many_files', `a theme has at most ${policy.limits.fileCount} files`);
      continue;
    }
    const remaining = policy.limits.themeBytes - total;
    const allowedBytes = Math.min(candidate.limit, remaining);
    if (allowedBytes <= 0) {
      ignore(candidate.path, 'total_size', `a theme is at most ${policy.limits.themeBytes} bytes`);
      continue;
    }
    let bytes: Uint8Array;
    try {
      // One byte over the allowance tells "too large" apart from a read failure.
      bytes = await workshop.readFile(posix.join(root, candidate.path), allowedBytes + 1);
    } catch (error) {
      if (candidate.size > allowedBytes) {
        ignore(candidate.path, 'total_size', `a theme is at most ${policy.limits.themeBytes} bytes`);
        continue;
      }
      ignore(candidate.path, 'unreadable', error instanceof Error ? error.message : 'the read failed');
      continue;
    }
    if (bytes.byteLength > allowedBytes) {
      const overTheme = allowedBytes < candidate.limit;
      ignore(candidate.path, overTheme ? 'total_size' : 'too_large', overTheme ? `a theme is at most ${policy.limits.themeBytes} bytes` : `over the ${candidate.limit} byte limit`);
      continue;
    }
    if (candidate.isText) {
      try {
        files[candidate.path] = decoder.decode(bytes);
      } catch {
        ignore(candidate.path, 'invalid_utf8', 'text files must be valid UTF-8');
        continue;
      }
    } else {
      binaries[candidate.path] = { bytes: bytes.byteLength, sniff: sniffBinary(bytes) };
      binaryContents[candidate.path] = bytes;
    }
    total += bytes.byteLength;
    count++;
  }

  const required = new Set(policy.requiredTemplates);
  const extraTemplates = Object.keys(files)
    .map((path) => /^templates\/([^/]+)\.json$/u.exec(path)?.[1])
    .filter((name): name is string => name !== undefined && !required.has(name))
    .toSorted(collator);

  return { files, binaries, symlinks: symlinks.toSorted(collator), extraTemplates, binaryContents, ignored };
}
