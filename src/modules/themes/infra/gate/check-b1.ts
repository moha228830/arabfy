// b1, structure (spec §11.5): files and required templates exist, the layout
// outputs what the engine fills in, paths and extensions are on the allowed
// list, no SVG, no symbolic links, and the file count is within the limit.
import { LAYOUT_REQUIRED_OUTPUTS, LIMITS, REQUIRED_FILES, REQUIRED_TEMPLATES, THEME_FOLDERS } from '../../domain/contract.ts';
import type { GateProblem } from '../../domain/gate-types.ts';
import type { BinarySniff, GateTheme } from '../../application/gate/types.ts';
import { outputsVariable } from './liquid-scan.ts';
import { extensionOf, problem } from './problem.ts';
import { modelOf } from './theme-model.ts';

const IMAGE_SNIFF: Readonly<Record<string, BinarySniff>> = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp', '.avif': 'avif', '.woff2': 'woff2' };

/** A path that stays inside the theme, in plain segments: no `..`, no leading slash, no backslash, no NUL. */
export function isCleanPath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\u0000')) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..');
}

function placement(path: string): GateProblem | undefined {
  const parts = path.split('/');
  const folder = parts[0] ?? '';
  const allowed = Object.hasOwn(THEME_FOLDERS, folder) ? THEME_FOLDERS[folder] : undefined;
  if (allowed === undefined) {
    return problem('b1.folder_not_allowed', path, `"${folder}" is not a theme folder (allowed: ${Object.keys(THEME_FOLDERS).join(', ')}).`, `"${folder}" ليس مجلدًا من مجلدات الثيم (المسموح: ${Object.keys(THEME_FOLDERS).join('، ')}).`);
  }
  if (parts.length !== 2) {
    return problem('b1.folder_not_allowed', path, 'files sit directly inside their folder; nested folders are not part of the contract.', 'الملفات توضع مباشرة داخل مجلدها، والمجلدات الفرعية ليست من العقد.');
  }
  const extension = extensionOf(path);
  if (!allowed.includes(extension)) {
    return problem('b1.extension_not_allowed', path, `the extension "${extension}" is not allowed in ${folder}/ (allowed: ${allowed.join(', ')}).`, `الامتداد "${extension}" غير مسموح في ${folder}/ (المسموح: ${allowed.join('، ')}).`);
  }
  return undefined;
}

export function checkStructure(theme: GateTheme): GateProblem[] {
  const out: GateProblem[] = [];
  const present = new Set([...Object.keys(theme.files), ...Object.keys(theme.binaries)]);

  if (present.size > LIMITS.fileCount) {
    out.push(problem('b1.too_many_files', undefined, `${String(present.size)} files; the limit is ${String(LIMITS.fileCount)}.`, `عدد الملفات ${String(present.size)} والحد ${String(LIMITS.fileCount)}.`));
  }
  for (const path of theme.symlinks) {
    out.push(problem('b1.symlink', path, 'a symbolic link is refused: links are never followed.', 'الرابط الرمزي مرفوض: لا تُتبع الروابط الرمزية.'));
  }
  for (const path of present) {
    if (!isCleanPath(path)) {
      out.push(problem('b1.path_invalid', path, 'the path leaves the theme or is not a plain relative path.', 'المسار يخرج من الثيم أو ليس مسارًا نسبيًا عاديًا.'));
      continue;
    }
    const extension = extensionOf(path);
    const text = theme.files[path];
    const binary = theme.binaries[path];
    if (extension === '.svg' || binary?.sniff === 'svg' || (text !== undefined && /^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/iu.test(text))) {
      out.push(problem('b1.svg_forbidden', path, 'SVG files are not allowed (they can carry script). Write icons inside Liquid.', 'ملفات SVG ممنوعة لأنها قد تحمل سكربتًا. اكتب الأيقونات داخل Liquid.'));
      continue;
    }
    const misplaced = placement(path);
    if (misplaced !== undefined) {
      out.push(misplaced);
      continue;
    }
    const expected = Object.hasOwn(IMAGE_SNIFF, extension) ? IMAGE_SNIFF[extension] : undefined;
    if (binary !== undefined && expected !== undefined && binary.sniff !== expected) {
      out.push(problem('b1.image_type_mismatch', path, `the bytes of this file are "${binary.sniff}", not "${expected}" as its name says.`, `محتوى الملف من نوع "${binary.sniff}" وليس "${expected}" كما يقول اسمه.`));
    }
  }

  for (const required of REQUIRED_FILES) {
    if (!present.has(required)) out.push(problem('b1.file_missing', required, 'a required file is missing.', 'ملف إلزامي غير موجود.'));
  }
  for (const name of [...REQUIRED_TEMPLATES, ...theme.extraTemplates]) {
    const path = `templates/${name}.json`;
    if (!present.has(path)) out.push(problem('b1.file_missing', path, `the template "${name}" is required but missing.`, `القالب "${name}" مطلوب وغير موجود.`));
  }

  const layout = modelOf(theme).liquidFiles.find((f) => f.path === 'layout/theme.liquid');
  if (layout !== undefined) {
    for (const name of LAYOUT_REQUIRED_OUTPUTS) {
      if (!outputsVariable(layout.scan, name)) {
        out.push(problem('b1.layout_output_missing', layout.path, `the layout must output {{ ${name} }}.`, `يجب أن يخرج ملف layout القيمة {{ ${name} }}.`));
      }
    }
  }
  return out;
}
