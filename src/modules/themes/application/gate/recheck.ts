// The publish re-check (spec §11.4): publish and rollback re-run b2, b3 and b6
// on the current contract and the store's current data, through the gate
// itself, so the rules live in one place. An old `passed` alone is not enough.
import type { GateProblem } from '../../domain/gate-types.ts';
import type { Recheck } from '../publish-ports.ts';
import { runGate } from './run-gate.ts';
import type { GateDeps, GateInput } from './types.ts';

export interface GateRecheckDeps {
  readonly gate: GateDeps;
  /** The version's files as the gate takes them, or undefined if they are gone. */
  readonly loadTheme: (storeId: string, versionId: string) => Promise<GateInput | undefined>;
}

const MISSING: GateProblem = {
  code: 'gate.version_missing',
  file: undefined,
  message: { ar: 'ملفات هذه النسخة غير موجودة، فلا يمكن فحصها.', en: 'The files of this version are missing, so it cannot be checked.' },
};

export function createGateRecheck(deps: GateRecheckDeps): Recheck {
  return async (target) => {
    const theme = await deps.loadTheme(target.storeId, target.versionId);
    if (theme === undefined) return { passed: false, problems: [MISSING] };
    const result = await runGate({ ...theme, storeId: target.storeId, recheckOnly: true }, deps.gate);
    if (result.passed) return { passed: true };
    return { passed: false, problems: result.checks.filter((c) => c.outcome === 'fail').flatMap((c) => c.problems) };
  };
}
