// The theme read once for all the static checks: every Liquid file scanned and
// parsed, every JSON file parsed. A file that cannot be read is recorded with
// its error (b2 reports it) and left out of what the other checks look at, so
// one broken file is reported by one check.
import type { Liquid, Template } from 'liquidjs';
import type { GateTheme } from '../../application/gate/types.ts';
import { createGateLiquid, parseFile } from './gate-liquid.ts';
import { scanLiquid, type LiquidScan } from './liquid-scan.ts';
import { isJsonPath, isLiquidPath } from './problem.ts';

export interface LiquidFile {
  readonly path: string;
  readonly scan: LiquidScan;
  /** The parsed templates, or undefined when the file could not be read. */
  readonly templates: Template[] | undefined;
  /** Why it could not be read. */
  readonly error: string | undefined;
}

export type JsonFile = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly error: string };

export interface ThemeModel {
  readonly theme: GateTheme;
  readonly liquid: Liquid;
  readonly liquidFiles: readonly LiquidFile[];
  readonly json: ReadonlyMap<string, JsonFile>;
}

// disposable-cache: a parse of one theme object, remade from the theme on a miss
const cache = new WeakMap<GateTheme, ThemeModel>();

function parseJson(text: string): JsonFile {
  try {
    const value: unknown = JSON.parse(text);
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'invalid JSON' };
  }
}

export function modelOf(theme: GateTheme): ThemeModel {
  const hit = cache.get(theme);
  if (hit !== undefined) return hit;
  const paths = Object.keys(theme.files).toSorted();
  const scans = paths.filter(isLiquidPath).map((path) => scanLiquid(path, theme.files[path] ?? ''));
  const liquid = createGateLiquid(scans);
  const liquidFiles = scans.map((scan): LiquidFile => {
    if (scan.error !== undefined) return { path: scan.file, scan, templates: undefined, error: scan.error };
    const parsed = parseFile(liquid, scan.file, theme.files[scan.file] ?? '');
    return 'error' in parsed ? { path: scan.file, scan, templates: undefined, error: parsed.error } : { path: scan.file, scan, templates: parsed.templates, error: undefined };
  });
  const json = new Map<string, JsonFile>();
  for (const path of paths.filter(isJsonPath)) json.set(path, parseJson(theme.files[path] ?? ''));
  const model: ThemeModel = { theme, liquid, liquidFiles, json };
  cache.set(theme, model);
  return model;
}

/** The JSON of a file that parsed; undefined for a file that is missing or broken. */
export function jsonOf(model: ThemeModel, path: string): unknown {
  const file = model.json.get(path);
  return file?.ok === true ? file.value : undefined;
}
