// The theme gate, wired (spec §11.5). `runGate` is the use case; this builds
// its dependencies: the static checks, the sample page targets, and whichever
// renderer and browser the caller supplies.
import type { BrowserChecks, GateDeps, GateOptions, PageTargets } from '../../application/gate/types.ts';
import type { Renderer } from '../../domain/render-types.ts';
import { createPageTargets } from './page-targets.ts';
import { createStaticChecks } from './static-checks.ts';

export { runGate, isInfrastructureFailure, GATE_OPTIONS } from '../../application/gate/run-gate.ts';
export { createPlaywrightChecks } from './playwright-checks.ts';
export { createPageTargets } from './page-targets.ts';
export { readThemeDirectory, sniffBinary } from './theme-directory.ts';
export { storefrontCsp, GATE_CSP, GATE_ORIGIN } from './csp.ts';

export interface GateWiring {
  readonly renderer: Renderer;
  readonly browser: BrowserChecks;
  readonly targets?: PageTargets | undefined;
  readonly readBinary?: GateDeps['readBinary'];
  readonly options?: Partial<GateOptions> | undefined;
  readonly observe?: GateDeps['observe'];
}

export function createGateDeps(wiring: GateWiring): GateDeps {
  return {
    renderer: wiring.renderer,
    browser: wiring.browser,
    checks: createStaticChecks(),
    targets: wiring.targets ?? createPageTargets(),
    readBinary: wiring.readBinary,
    options: wiring.options,
    observe: wiring.observe,
  };
}
