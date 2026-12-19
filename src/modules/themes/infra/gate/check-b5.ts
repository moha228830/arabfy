// b5, sizes (spec §11.5): a text file up to 256 KB, an image up to 2 MB, the
// whole theme up to 30 MB.
import { LIMITS } from '../../domain/contract.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { GateTheme } from '../../application/gate/types.ts';
import { byteLength, extensionOf, problem } from './problem.ts';

const kb = (bytes: number): string => `${String(Math.round(bytes / 1024))} KB`;

export function checkSizes(theme: GateTheme): GateProblem[] {
  const out: GateProblem[] = [];
  let total = 0;
  for (const [path, text] of Object.entries(theme.files)) {
    const bytes = byteLength(text);
    total += bytes;
    if (bytes > LIMITS.textFileBytes) {
      out.push(problem('b5.text_too_large', path, `${kb(bytes)}; a text file is limited to ${kb(LIMITS.textFileBytes)}.`, `حجم الملف ${kb(bytes)} والحد الأقصى لملف النص ${kb(LIMITS.textFileBytes)}.`));
    }
  }
  for (const [path, file] of Object.entries(theme.binaries)) {
    total += file.bytes;
    if (file.bytes > LIMITS.imageFileBytes) {
      const kind = extensionOf(path) === '.woff2' ? 'font' : 'image';
      out.push(problem(`b5.${kind}_too_large`, path, `${kb(file.bytes)}; a ${kind} is limited to ${kb(LIMITS.imageFileBytes)}.`, `حجم الملف ${kb(file.bytes)} والحد الأقصى ${kb(LIMITS.imageFileBytes)}.`));
    }
  }
  if (total > LIMITS.themeBytes) {
    out.push(problem('b5.theme_too_large', undefined, `the theme is ${kb(total)}; the limit is ${kb(LIMITS.themeBytes)}.`, `حجم الثيم ${kb(total)} والحد الأقصى ${kb(LIMITS.themeBytes)}.`));
  }
  return out;
}
