// check_theme (spec §12.5): the workshop's files go to the server, the server runs
// the gate's static and render checks (b1 to b6) and returns what is wrong. The
// answer is advice: the approved gate, run after the build, decides. b7 and b8
// need a real browser running untrusted theme code and are never run here, so
// the gate is given a browser that says it is absent and its two verdicts are
// dropped from the answer.
import type { GateCheckId, GateDeps, GateProblem } from '../../../themes/index.ts';
import type { CheckThemeRequest, CheckThemeResponse, ToolProblem } from '../../domain/tools.ts';
import type { JobTokenClaims } from '../../domain/usage.ts';
import type { KeyedMutex } from './keyed-mutex.ts';
import type { GateRunner } from './ports.ts';
import { toGateInput } from './theme-input.ts';

/** The checks check_theme reports. */
export const ADVISORY_CHECKS: readonly GateCheckId[] = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'];

/** The browser handed to the gate for advice: it never opens one. Its b7 and b8 verdicts are not reported. */
export const advisoryBrowser: GateDeps['browser'] = {
  run: () => Promise.resolve({ available: false, reason: 'check_theme gives advice from b1 to b6; the browser checks run only in the approved gate.' }),
};

/** Most problems returned in one answer: enough to fix a theme from, small enough to read. */
const MAX_PROBLEMS = 100;

export interface CheckThemeDeps {
  readonly gate: GateRunner;
  readonly mutex: KeyedMutex;
}

function toToolProblem(one: GateProblem): ToolProblem {
  return one.file === undefined ? { code: one.code, message: one.message.en } : { code: one.code, file: one.file, message: one.message.en };
}

export function createCheckTheme(deps: CheckThemeDeps): (claims: JobTokenClaims, request: CheckThemeRequest) => Promise<CheckThemeResponse> {
  return async (claims, request) => {
    const theme = toGateInput(request.files);
    if (!theme.ok) return { passed: false, problems: theme.problems.slice(0, MAX_PROBLEMS) };
    // One check at a time per job: a model that asks twice at once gets two answers in turn, not two renders at once.
    const result = await deps.mutex.run(`check:${claims.jobId}`, () => deps.gate(theme.input));
    const advised = result.checks.filter((check) => ADVISORY_CHECKS.includes(check.id));
    const problems = advised.flatMap((check) => check.problems);
    // A renderer or a database that could not do its job is the server's fault, not the theme's: say so with a failure, not with a problem list.
    if (problems.some((one) => one.code.startsWith('infra.'))) throw new Error('the gate could not run its checks');
    return {
      passed: advised.every((check) => check.outcome !== 'fail'),
      problems: problems.slice(0, MAX_PROBLEMS).map(toToolProblem),
    };
  };
}
