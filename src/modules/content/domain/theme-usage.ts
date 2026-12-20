// Which theme versions use a content type or one of its fields (CNT-2, spec 9.4).
// A theme reads content as `content.branches` (or `content['branches']`, or by a
// name held in a setting: `content[section.settings.content_type]`) and reads a
// field as a property of the entry (`branch.city`, `branch['city']`). The check
// is a reading of the Liquid text, so it leans toward refusing: a use it cannot
// rule out counts as a use. The merchant can always hide the field instead.
// Pure.

/** One Liquid file of a version that a rollback could return to. */
export interface ThemeSourceFile {
  readonly versionId: string;
  readonly versionStatus: string;
  readonly path: string;
  readonly content: string;
}

export interface VersionUse {
  readonly id: string;
  readonly status: string;
}

// A handle and a key are lowercase letters, digits and underscores: nothing here needs escaping.
const WORD_END = '(?![a-z0-9_])';

function typePattern(handle: string): RegExp {
  // `content` is the whole word: not `mycontent`, not a property such as `x.content`.
  const root = '(?<![\\w.])content';
  const direct = `${root}\\s*\\.\\s*${handle}${WORD_END}`;
  const bracket = `${root}\\s*\\[\\s*['"]${handle}['"]\\s*\\]`;
  // A name computed at render time: any type could be the one read.
  const dynamic = `${root}\\s*\\[\\s*(?!['"])`;
  return new RegExp(`${direct}|${bracket}|${dynamic}`, 'u');
}

function fieldPattern(key: string): RegExp {
  return new RegExp(`\\.\\s*${key}${WORD_END}|\\[\\s*['"]${key}['"]\\s*\\]`, 'u');
}

export function referencesType(source: string, handle: string): boolean {
  return typePattern(handle).test(source);
}

export function referencesField(source: string, key: string): boolean {
  return fieldPattern(key).test(source);
}

function byVersion(files: readonly ThemeSourceFile[]): Map<string, ThemeSourceFile[]> {
  const grouped = new Map<string, ThemeSourceFile[]>();
  for (const file of files) grouped.set(file.versionId, [...(grouped.get(file.versionId) ?? []), file]);
  return grouped;
}

function useOf(files: readonly ThemeSourceFile[]): VersionUse | undefined {
  const first = files[0];
  return first === undefined ? undefined : { id: first.versionId, status: first.versionStatus };
}

/** The versions with a file that reads the type. */
export function versionsUsingType(files: readonly ThemeSourceFile[], handle: string): readonly VersionUse[] {
  const uses: VersionUse[] = [];
  for (const group of byVersion(files).values()) {
    const use = useOf(group);
    if (use !== undefined && group.some((f) => referencesType(f.content, handle))) uses.push(use);
  }
  return uses;
}

/** The versions that read the type and, somewhere, a property named like the field. */
export function versionsUsingField(files: readonly ThemeSourceFile[], handle: string, key: string): readonly VersionUse[] {
  const uses: VersionUse[] = [];
  for (const group of byVersion(files).values()) {
    const use = useOf(group);
    const readsType = group.some((f) => referencesType(f.content, handle));
    if (use !== undefined && readsType && group.some((f) => referencesField(f.content, key))) uses.push(use);
  }
  return uses;
}
