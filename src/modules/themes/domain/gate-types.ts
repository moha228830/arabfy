// The theme gate's result (spec §11.5). A typed record: every check, its
// outcome and a message in both languages. The merchant sees it in their
// language; the build engine gets it to fix the theme.

export const GATE_CHECKS = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7', 'b8', 'b9', 'b10', 'b11'] as const;
export type GateCheckId = (typeof GATE_CHECKS)[number];

/** Checks that need the gate runner (an untrusted-code browser), §11.5. */
export const RUNNER_CHECKS: readonly GateCheckId[] = ['b7', 'b8'];

/** Checks re-run on publish and rollback (§11.4). */
export const PUBLISH_RECHECKS: readonly GateCheckId[] = ['b2', 'b3', 'b6'];

/**
 * pass: fine. fail: blocks. warn: fails on the store's own data exactly as the
 * published version does, so it is reported and does not block (§11.5).
 * skipped: not run (only allowed when an earlier blocking failure makes it moot).
 */
export type GateOutcome = 'pass' | 'fail' | 'warn' | 'skipped';

export interface GateProblem {
  /** Stable machine code, e.g. "b3.tag_not_allowed". */
  readonly code: string;
  readonly file: string | undefined;
  readonly message: { readonly ar: string; readonly en: string };
}

export interface GateCheckResult {
  readonly id: GateCheckId;
  readonly outcome: GateOutcome;
  readonly problems: readonly GateProblem[];
  readonly ms: number;
}

export interface GateResult {
  readonly passed: boolean;
  readonly contractVersion: number;
  readonly checks: readonly GateCheckResult[];
  readonly ms: number;
}

/** The gate passes when no check failed and every check ran or was legitimately skipped. */
export function gatePassed(checks: readonly GateCheckResult[]): boolean {
  return checks.every((c) => c.outcome !== 'fail') && GATE_CHECKS.every((id) => checks.some((c) => c.id === id));
}
