// The renderer the theme gate renders its sample pages with: a pool of its own, with the time limits of a gate and
// not those of a shopper's page.
//
// What the two limits of the storefront protect against is a runaway template (a loop that never ends, an inflated
// filter): it must be cut off from outside, because the cooperative limit of liquidjs is only a second layer (§11.6).
// For a shopper that cut is also the longest he can be made to wait (2 s, then the 503 page). The gate has no shopper
// waiting: it renders about twenty sample pages once per save, each in tens of milliseconds, and the only thing the
// 2 s did there was lose to the clock when the server was busy, so that a valid theme was refused for the load of
// the machine and not for anything in it (THM-1 flaked; a merchant's save could fail). A separate pool with a longer
// limit keeps the protection, because a runaway template is still killed (at 10 s, inside the check's own 60 s and
// the gate's 120 s), and keeps the storefront's 2 s for its own pool, which a gate's long render can no longer
// occupy. Speed itself is still judged by b11, on its own 200 ms budget for the best of three warm renders.
import { LIMITS } from '../../domain/contract.ts';
import { createRenderPool, type RenderPool, type RenderPoolOptions } from './pool.ts';

/** The kill timer of one gate render, and the cooperative limit of liquidjs under it (always the smaller). */
export const GATE_RENDER_LIMITS = { renderTimeoutMs: 10_000, liquidRenderLimitMs: 8_000, queueTimeoutMs: 60_000 } as const;

// Two workers: a gate renders its pages one after the other, and every worker holds a parsed copy of the themes it saw.
const GATE_WORKERS = 2;

export function createGateRenderPool(options: RenderPoolOptions = {}): RenderPool {
  return createRenderPool({
    size: GATE_WORKERS,
    renderTimeoutMs: GATE_RENDER_LIMITS.renderTimeoutMs,
    queueTimeoutMs: GATE_RENDER_LIMITS.queueTimeoutMs,
    liquidLimits: { renderLimit: GATE_RENDER_LIMITS.liquidRenderLimitMs },
    ...options,
  });
}

/** What the gate's limits must keep true, so a test says it and a change that breaks it is seen. */
export const gateLimitsHold = (): boolean =>
  GATE_RENDER_LIMITS.liquidRenderLimitMs < GATE_RENDER_LIMITS.renderTimeoutMs && GATE_RENDER_LIMITS.renderTimeoutMs > LIMITS.renderTimeoutMs && GATE_RENDER_LIMITS.renderTimeoutMs <= 60_000;
