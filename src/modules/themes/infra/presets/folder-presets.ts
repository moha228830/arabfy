// The shipped presets read from `themes/base/presets/<id>.json` once, at start, and checked against the base theme
// that sits beside them: a file that is malformed, names a setting or a section the theme does not have, leaves
// part of the look unset or fails the contrast check stops the program (or the test) with the file and the reason.
// A preset is data of the platform: nothing here is copied into a store's theme folder.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkPreset } from '../../domain/preset-check.ts';
import { PresetFile, type Preset, type PresetLibrary } from '../../domain/presets.ts';
import { readThemeDirectory } from '../gate/theme-directory.ts';

export class PresetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PresetError';
  }
}

/** The order the catalogue shows them in: the default first. */
const ORDER = ['souq', 'atelier', 'maison', 'volt', 'flora', 'mataam'];

async function readOne(dir: string, file: string): Promise<Preset> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(join(dir, file), 'utf8'));
  } catch {
    throw new PresetError(`preset file ${file} is not valid JSON`);
  }
  const parsed = PresetFile.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new PresetError(`preset file ${file} is malformed: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim());
  }
  if (`${parsed.data.id}.json` !== file) throw new PresetError(`preset file ${file} names another id: ${parsed.data.id}`);
  return parsed.data;
}

/** Reads and checks every preset under `<themes>/base/presets`. Throws a `PresetError` that names the first problem found. */
export async function loadPresets(options: { readonly themesDir: string }): Promise<PresetLibrary> {
  const dir = join(options.themesDir, 'base', 'presets');
  const base = (await readThemeDirectory(join(options.themesDir, 'base'))).files;
  const files = (await readdir(dir)).filter((name) => name.endsWith('.json')).toSorted();
  const presets: Preset[] = [];
  for (const file of files) presets.push(await readOne(dir, file));
  return libraryOf(presets, base);
}

/** The same checks over presets already in memory (the tests build broken ones). */
export function libraryOf(presets: readonly Preset[], base: Readonly<Record<string, string>>): PresetLibrary {
  for (const preset of presets) {
    const problems = checkPreset(preset, base);
    if (problems.length > 0) throw new PresetError(problems.join('; '));
  }
  const ranked = presets.toSorted((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
  const byId = new Map(ranked.map((p) => [p.id, p]));
  return { list: () => ranked, get: (id) => byId.get(id) };
}

function rank(id: string): number {
  const at = ORDER.indexOf(id);
  return at < 0 ? ORDER.length : at;
}
