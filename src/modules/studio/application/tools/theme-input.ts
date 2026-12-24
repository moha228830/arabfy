// What a workshop sends to check_theme, turned into what the gate reads. The
// workshop is untrusted and its client is only a convenience: every rule the
// pull applies to a real workshop (spec §12.3) is applied here to the request
// too, and what breaks one comes back as a problem the model can fix, never as
// a crash and never as a file the gate sees.
import { posix } from 'node:path';
import { LIMITS, REQUIRED_TEMPLATES, THEME_FOLDERS, type BinarySniff, type GateInput } from '../../../themes/index.ts';
import type { ToolFile, ToolProblem } from '../../domain/tools.ts';
import { pathProblem, sniffBinary } from '../pull/pull-theme.ts';

const TEXT_EXTENSIONS: ReadonlySet<string> = new Set(['.liquid', '.json', '.css', '.js']);
const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u;

export type ThemeInput = { readonly ok: true; readonly input: GateInput } | { readonly ok: false; readonly problems: readonly ToolProblem[] };

const problem = (code: string, file: string | undefined, message: string): ToolProblem => (file === undefined ? { code, message } : { code, file, message });

export function toGateInput(files: readonly ToolFile[]): ThemeInput {
  const problems: ToolProblem[] = [];
  const text: Record<string, string> = {};
  const binaries: Record<string, { bytes: number; sniff: BinarySniff }> = {};
  const binaryContents: Record<string, Uint8Array> = {};
  const extraTemplates: string[] = [];
  const seen = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let total = 0;

  if (files.length > LIMITS.fileCount) {
    return { ok: false, problems: [problem('door.too_many_files', undefined, `A theme has at most ${String(LIMITS.fileCount)} files; ${String(files.length)} were sent.`)] };
  }
  for (const file of files) {
    const bad = pathProblem(file.path);
    if (bad !== undefined) {
      problems.push(problem('door.bad_path', undefined, `A file path was refused: ${bad}.`));
      continue;
    }
    const folder = file.path.split('/')[0] ?? '';
    const allowed = Object.hasOwn(THEME_FOLDERS, folder) && file.path.includes('/') ? THEME_FOLDERS[folder] : undefined;
    const extension = posix.extname(file.path).toLowerCase();
    if (allowed === undefined || !allowed.includes(extension)) {
      problems.push(problem('door.outside_contract', file.path, 'This file is not in a theme folder with an allowed extension.'));
      continue;
    }
    const key = file.path.normalize('NFKC').toLowerCase();
    if (seen.has(key)) {
      problems.push(problem('door.duplicate_path', file.path, 'Two files have the same path (case and Unicode form are ignored).'));
      continue;
    }
    seen.add(key);

    const isText = TEXT_EXTENSIONS.has(extension);
    const limit = isText ? LIMITS.textFileBytes : LIMITS.imageFileBytes;
    let bytes: Uint8Array;
    if (file.encoding === 'base64') {
      if (!BASE64.test(file.content)) {
        problems.push(problem('door.bad_encoding', file.path, 'The content is not valid base64.'));
        continue;
      }
      bytes = Buffer.from(file.content, 'base64');
    } else if (isText) {
      bytes = Buffer.from(file.content, 'utf8');
    } else {
      problems.push(problem('door.bad_encoding', file.path, 'A binary file must be sent as base64.'));
      continue;
    }
    if (bytes.byteLength > limit) {
      problems.push(problem('door.too_large', file.path, `The file is ${String(bytes.byteLength)} bytes; the limit is ${String(limit)}.`));
      continue;
    }
    total += bytes.byteLength;
    if (total > LIMITS.themeBytes) {
      problems.push(problem('door.theme_too_large', file.path, `A theme is at most ${String(LIMITS.themeBytes)} bytes.`));
      break;
    }
    if (isText) {
      try {
        text[file.path] = decoder.decode(bytes);
      } catch {
        problems.push(problem('door.bad_encoding', file.path, 'Text files must be valid UTF-8.'));
        continue;
      }
      const name = /^templates\/([^/]+)\.json$/u.exec(file.path)?.[1];
      if (name !== undefined && !(REQUIRED_TEMPLATES as readonly string[]).includes(name)) extraTemplates.push(name);
    } else {
      binaries[file.path] = { bytes: bytes.byteLength, sniff: sniffBinary(bytes) };
      // The bytes go to the gate's browser exactly as they do for the platform's own save, so the AI's check and the gate agree.
      binaryContents[file.path] = bytes;
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  return { ok: true, input: { files: text, binaries, binaryContents, symlinks: [], extraTemplates } };
}
