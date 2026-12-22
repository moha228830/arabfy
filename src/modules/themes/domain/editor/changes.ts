// What publishing the working draft would change (spec 11.4.1, the approval window), worked out from the files and
// pictures of two versions alone: the sections added, removed, moved, hidden or shown, the settings whose value
// differs (all counted, the first few named) and the pictures only the draft has. Pure, and lenient the way the
// editor's own view is: a file that cannot be read shows less, it never throws.
import type { ThemeSource } from '../render-types.ts';
import type { ThemeBinaries } from '../theme-binaries.ts';
import type { EditorSetting, Words } from './schema.ts';
import { buildEditorView, type EditorSectionView, type EditorView } from './view.ts';

/** How many setting names are listed; the count always covers every one. */
export const NAMED_SETTINGS_MAX = 30;

export interface VersionSnapshot {
  /** Undefined when the store has nothing live: everything of the other side is then new. */
  readonly files: ThemeSource | undefined;
  readonly binaries: ThemeBinaries;
}

export interface SectionRef {
  readonly template: string;
  readonly id: string;
  readonly type: string;
  readonly name: Words;
}

export interface SettingRef {
  readonly scope: 'theme' | 'section';
  /** The section it belongs to, for a section's or a block's setting. */
  readonly section?: Words;
  readonly label: Words;
}

export interface ChangeSummary {
  readonly changed: boolean;
  readonly sections: {
    readonly added: readonly SectionRef[];
    readonly removed: readonly SectionRef[];
    /** Pages where sections that stayed now stand in another order, with the new order. */
    readonly reordered: readonly { readonly template: string; readonly sections: readonly SectionRef[] }[];
    readonly hidden: readonly SectionRef[];
    readonly shown: readonly SectionRef[];
  };
  readonly settings: { readonly count: number; readonly names: readonly SettingRef[] };
  readonly images: { readonly added: readonly string[]; readonly changed: readonly string[]; readonly removed: readonly string[] };
}

/** A section's address across the two versions: a page's section by page and id, a layout section by id. */
const FIXED = '(layout)';

interface Located {
  readonly ref: SectionRef;
  readonly section: EditorSectionView;
}

function locate(view: EditorView): ReadonlyMap<string, Located> {
  const found = new Map<string, Located>();
  const put = (template: string, section: EditorSectionView): void => {
    found.set(`${template}\u0000${section.id}`, { ref: { template, id: section.id, type: section.type, name: section.name }, section });
  };
  for (const page of view.pages) for (const section of page.sections) put(page.template, section);
  for (const section of view.fixed) put(FIXED, section);
  return found;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(b);
}

const paths = (binaries: ThemeBinaries): readonly string[] => Object.keys(binaries).toSorted();

function labelOf(settings: readonly EditorSetting[], id: string): Words {
  return settings.find((setting) => setting.id === id)?.label ?? { ar: id, en: id };
}

function differing(before: Readonly<Record<string, unknown>>, after: Readonly<Record<string, unknown>>): readonly string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((id) => !same(before[id], after[id])).toSorted();
}

function sectionSettings(was: Located, now: Located, view: EditorView): readonly SettingRef[] {
  const type = view.sectionTypes.find((candidate) => candidate.type === now.section.type);
  const section = now.ref.name;
  const own = differing(was.section.settings, now.section.settings).map((id): SettingRef => ({ scope: 'section', section, label: labelOf(type?.settings ?? [], id) }));
  const blocks = now.section.blocks.flatMap((block) => {
    const earlier = was.section.blocks.find((candidate) => candidate.id === block.id);
    if (earlier === undefined) return [];
    const schema = type?.blocks.find((candidate) => candidate.type === block.type)?.settings ?? [];
    return differing(earlier.settings, block.settings).map((id): SettingRef => ({ scope: 'section', section, label: labelOf(schema, id) }));
  });
  return [...own, ...blocks];
}

export function summarizeChanges(published: VersionSnapshot, draft: VersionSnapshot): ChangeSummary {
  const before = buildEditorView(published.files ?? {});
  const after = buildEditorView(draft.files ?? {});
  const was = locate(before);
  const now = locate(after);

  const added = [...now].filter(([key]) => !was.has(key)).map(([, found]) => found.ref);
  const removed = [...was].filter(([key]) => !now.has(key)).map(([, found]) => found.ref);
  const hidden: SectionRef[] = [];
  const shown: SectionRef[] = [];
  const named: SettingRef[] = [];
  for (const [key, found] of now) {
    const earlier = was.get(key);
    if (earlier === undefined) continue;
    if (!earlier.section.disabled && found.section.disabled) hidden.push(found.ref);
    if (earlier.section.disabled && !found.section.disabled) shown.push(found.ref);
    named.push(...sectionSettings(earlier, found, after));
  }

  const reordered = after.pages.flatMap((page) => {
    const earlier = before.pages.find((candidate) => candidate.template === page.template);
    if (earlier === undefined) return [];
    const kept = new Set(page.sections.map((section) => section.id).filter((id) => earlier.sections.some((section) => section.id === id)));
    const order = (sections: readonly EditorSectionView[]): string[] => sections.map((section) => section.id).filter((id) => kept.has(id));
    if (same(order(earlier.sections), order(page.sections))) return [];
    return [{ template: page.template, sections: page.sections.flatMap((section) => now.get(`${page.template}\u0000${section.id}`)?.ref ?? []) }];
  });

  const themeLabels = after.theme.groups.flatMap((group) => group.settings);
  // With nothing live there is nothing to compare a value with: the whole design is new, and it is the sections that say so.
  const themeChanges = published.files === undefined ? [] : differing(before.theme.values, after.theme.values).map((id): SettingRef => ({ scope: 'theme', label: labelOf(themeLabels, id) }));
  const everySetting = [...themeChanges, ...named];

  const imagesAdded = paths(draft.binaries).filter((path) => !Object.hasOwn(published.binaries, path));
  const imagesRemoved = paths(published.binaries).filter((path) => !Object.hasOwn(draft.binaries, path));
  const imagesChanged = paths(draft.binaries).filter((path) => {
    const earlier = Object.hasOwn(published.binaries, path) ? published.binaries[path] : undefined;
    const later = draft.binaries[path];
    return earlier !== undefined && later !== undefined && !sameBytes(earlier, later);
  });

  const sections = { added, removed, reordered, hidden, shown };
  const changed = everySetting.length > 0 || imagesAdded.length + imagesRemoved.length + imagesChanged.length > 0 || Object.values(sections).some((list) => list.length > 0);
  return { changed, sections, settings: { count: everySetting.length, names: everySetting.slice(0, NAMED_SETTINGS_MAX) }, images: { added: imagesAdded, changed: imagesChanged, removed: imagesRemoved } };
}
