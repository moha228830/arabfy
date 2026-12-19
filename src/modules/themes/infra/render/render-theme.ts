// One render, start to finish (spec §11.6), on a data source the caller opened:
// engine for the theme version, page composition, and every outcome as a
// RenderResult. Runs inside a worker, under the pool's external timer.
import type { RenderRequest, RenderResult, ThemeSource } from '../../domain/render-types.ts';
import type { StorefrontData } from '../../domain/storefront-data.ts';
import { composePage } from './compose.ts';
import { DEFAULT_LIQUID_LIMITS, ThemeEngine, type LiquidLimits } from './engine.ts';
import { RenderEnv, type RenderInput } from './env.ts';
import { toFailure } from './errors.ts';

const fingerprint = (files: ThemeSource): string => {
  let size = 0;
  for (const text of Object.values(files)) size += text.length;
  return `${Object.keys(files).length}:${size}`;
};

/** Engines by theme version (versions never change), bounded; the oldest use goes first. */
export class EngineCache {
  private readonly engines = new Map<string, { engine: ThemeEngine; print: string }>();
  private readonly limit: number;
  private readonly limits: LiquidLimits;

  constructor(limit: number, limits: Partial<LiquidLimits> = {}) {
    this.limit = Math.max(1, limit);
    this.limits = { ...DEFAULT_LIQUID_LIMITS, ...limits };
  }

  /** The engine this cache holds for a version, if any; asking counts as a use. */
  find(themeVersionId: string): ThemeEngine | undefined {
    const hit = this.engines.get(themeVersionId);
    if (hit === undefined) return undefined;
    this.engines.delete(themeVersionId);
    this.engines.set(themeVersionId, hit);
    return hit.engine;
  }

  /** The engine for a request that carries its files: the held one when the files are the ones it was built from. */
  get(request: RenderRequest): ThemeEngine {
    const print = fingerprint(request.files);
    const hit = this.engines.get(request.themeVersionId);
    if (hit !== undefined && hit.print === print) {
      this.engines.delete(request.themeVersionId);
      this.engines.set(request.themeVersionId, hit);
      return hit.engine;
    }
    const engine = new ThemeEngine(request.themeVersionId, request.files, this.limits);
    this.engines.set(request.themeVersionId, { engine, print });
    for (const oldest of this.engines.keys()) {
      if (this.engines.size <= this.limit) break;
      this.engines.delete(oldest);
    }
    return engine;
  }
}

/** Renders on the engine `engineOf` returns; a failure to make the engine is a failure of the render. */
export async function renderWith(request: RenderInput, data: StorefrontData, engineOf: () => ThemeEngine): Promise<RenderResult> {
  const start = performance.now();
  let env: RenderEnv | undefined;
  try {
    const engine = engineOf();
    env = new RenderEnv(request, data, engine);
    const html = await composePage(engine, env);
    return { ok: true, html, queries: env.queries, ms: performance.now() - start };
  } catch (error) {
    // The budget wins over whatever liquidjs made of the error it caused.
    const failure = env?.exceeded === undefined ? toFailure(error) : { kind: 'budget' as const, queries: env.exceeded };
    return { ok: false, failure, ms: performance.now() - start };
  }
}

export function renderTheme(request: RenderRequest, data: StorefrontData, engines: EngineCache): Promise<RenderResult> {
  return renderWith(request, data, () => engines.get(request));
}
