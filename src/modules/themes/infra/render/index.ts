// The theme renderer (spec §11.6): a fixed pool of worker threads, each render
// under an external timer. The one entry point for the rest of the program.
export { createRenderPool } from './pool.ts';
export type { RenderPool, RenderPoolOptions, RenderPoolStats } from './pool.ts';
export { createGateRenderPool, GATE_RENDER_LIMITS } from './gate-pool.ts';
