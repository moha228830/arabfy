// Shared by the gate tests: the base theme as a GateInput, small edits to it,
// and the one browser stand-in non-browser tests may use.
import { fileURLToPath } from 'node:url';
import type { GateResult, GateCheckId } from '../../../../src/modules/themes/domain/gate-types.ts';
import type { BinaryFile, BrowserChecks, GateInput } from '../../../../src/modules/themes/application/gate/types.ts';
import type { Renderer } from '../../../../src/modules/themes/domain/render-types.ts';
import { openStorefrontData } from '../../../../src/modules/themes/infra/data/open.ts';
import { DEFAULT_LIQUID_LIMITS } from '../../../../src/modules/themes/infra/render/engine.ts';
import { createGateRenderPool, GATE_RENDER_LIMITS } from '../../../../src/modules/themes/infra/render/index.ts';
import { EngineCache, renderTheme } from '../../../../src/modules/themes/infra/render/render-theme.ts';
import { readThemeDirectory } from '../../../../src/modules/themes/infra/gate/theme-directory.ts';

export const BASE_DIR = fileURLToPath(new URL('../../../../themes/base/', import.meta.url));

let cached: GateInput | undefined;

export async function baseTheme(): Promise<GateInput> {
  cached ??= await readThemeDirectory(BASE_DIR);
  return cached;
}

export interface Edit {
  readonly set?: Readonly<Record<string, string>>;
  readonly remove?: readonly string[];
  readonly binaries?: Readonly<Record<string, BinaryFile>>;
  readonly symlinks?: readonly string[];
  readonly extraTemplates?: readonly string[];
  readonly storeId?: string;
  readonly publishedFiles?: Readonly<Record<string, string>>;
}

/** The theme with one change applied. The input is never mutated. */
export function edit(theme: GateInput, change: Edit): GateInput {
  const files: Record<string, string> = { ...theme.files, ...change.set };
  for (const path of change.remove ?? []) delete files[path];
  return {
    ...theme,
    files,
    binaries: { ...theme.binaries, ...change.binaries },
    symlinks: [...theme.symlinks, ...(change.symlinks ?? [])],
    extraTemplates: [...theme.extraTemplates, ...(change.extraTemplates ?? [])],
    storeId: change.storeId ?? theme.storeId,
    publishedFiles: change.publishedFiles ?? theme.publishedFiles,
  };
}

/** Replaces text in one file; the text must be there, so a test cannot silently edit nothing. */
export function replaceIn(theme: GateInput, path: string, from: string, to: string): GateInput {
  const text = theme.files[path];
  if (text === undefined) throw new Error(`fixture: ${path} is not in the base theme`);
  if (!text.includes(from)) throw new Error(`fixture: ${path} does not contain ${JSON.stringify(from)}`);
  return edit(theme, { set: { [path]: text.replace(from, to) } });
}

export function appendTo(theme: GateInput, path: string, extra: string): GateInput {
  const text = theme.files[path];
  if (text === undefined) throw new Error(`fixture: ${path} is not in the base theme`);
  return edit(theme, { set: { [path]: `${text}${extra}` } });
}

/** The ids of the checks that failed. */
export function failed(result: GateResult): GateCheckId[] {
  return result.checks.filter((c) => c.outcome === 'fail').map((c) => c.id);
}

/** Failed checks other than the two that need the browser. */
export function failedWithoutBrowser(result: GateResult): GateCheckId[] {
  return failed(result).filter((id) => id !== 'b7' && id !== 'b8');
}

export function codesOf(result: GateResult, id: GateCheckId): string[] {
  return (result.checks.find((c) => c.id === id)?.problems ?? []).map((p) => p.code);
}

export function outcomeOf(result: GateResult, id: GateCheckId): string | undefined {
  return result.checks.find((c) => c.id === id)?.outcome;
}

/**
 * The explicit stand-in for tests that do not start a browser. It says the
 * browser did not run, so the gate fails b7 and b8: a result built on it can
 * never be a pass, and these tests only judge the other nine checks.
 */
export const noBrowser: BrowserChecks = {
  run: () => Promise.resolve({ available: false, reason: 'no browser in this test' }),
};

export function prependTo(theme: GateInput, path: string, extra: string): GateInput {
  const text = theme.files[path];
  if (text === undefined) throw new Error(`fixture: ${path} is not in the base theme`);
  return edit(theme, { set: { [path]: `${extra}${text}` } });
}

/**
 * The renderer for the browser tests. The render pool's workers are plain Node
 * threads that load `.ts` files, which the browser service's Node 22.12 cannot
 * do unless it is started with `--experimental-strip-types` in NODE_OPTIONS
 * (newer Node does it by default). Where it can, the real pool is used; where
 * it cannot, the same engine runs in this thread, which is what the browser
 * checks need: they look at the HTML that comes out, not at thread isolation.
 */
export function browserTestRenderer(): Renderer & { readonly kind: 'pool' | 'in-process' } {
  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
  const native = major > 22 || (major === 22 && minor >= 18) || (process.env['NODE_OPTIONS'] ?? '').includes('--experimental-strip-types');
  if (native) {
    // The pool the production gate renders with (a gate's time limits, not a shopper's): a test that shares the machine with another run must not fail a valid theme on the clock.
    const pool = createGateRenderPool();
    return { kind: 'pool', render: (request) => pool.render(request), close: () => pool.close() };
  }
  if (process.env['ARABFY_ALLOW_IN_PROCESS_RENDER'] !== '1') {
    throw new Error('browser tests need the real render pool: run node 22.18+ or set NODE_OPTIONS=--experimental-strip-types (docker-compose.yml does)');
  }
  const engines = new EngineCache(16, { ...DEFAULT_LIQUID_LIMITS, renderLimit: GATE_RENDER_LIMITS.liquidRenderLimitMs });
  return {
    kind: 'in-process',
    render: async (request) => {
      const opened = await openStorefrontData(request.data, request.locale);
      try {
        return await renderTheme(request, opened.data, engines);
      } finally {
        await opened.close();
      }
    },
    close: () => Promise.resolve(),
  };
}
