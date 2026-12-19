// A ready-made `EngineRunInput` for engine tests: one place that knows the shape,
// so a change to the contract is one edit here.
import type { EngineDoors, EngineEvent, EngineRunInput } from '../../src/modules/studio/domain/engine.ts';
import type { Workshop } from '../../src/modules/studio/domain/workshop.ts';

export const THEME_ROOT = '/workspace/theme';

export const TEST_DOORS: EngineDoors = {
  relayUrl: 'http://10.0.5.2:8080/v1',
  toolsUrl: 'http://10.0.5.2:8081/tools',
  token: 'job-token-0123456789abcdef',
  modelId: 'test/model-1',
};

export interface BuiltInput {
  readonly input: EngineRunInput;
  readonly events: EngineEvent[];
  readonly controller: AbortController;
}

export function engineInput(workshop: Workshop, overrides: Partial<EngineRunInput> = {}): BuiltInput {
  const events: EngineEvent[] = [];
  const controller = new AbortController();
  const input: EngineRunInput = {
    jobId: 'job-1',
    workshop,
    themeRoot: THEME_ROOT,
    instructions: 'ابنِ متجرًا لبيع العطور',
    mode: 'build',
    context: { storeFacts: 'اسم المتجر: عطر الشرق. اللغات: ar, en. العملة: QAR.', recentJobs: [], answers: [] },
    doors: TEST_DOORS,
    signal: controller.signal,
    onEvent: (event) => events.push(event),
    ...overrides,
  };
  return { input, events, controller };
}
