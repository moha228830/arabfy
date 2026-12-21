// The funnel steps the program writes itself (spec 18): a revert that took is `rollback_used`, written with ids
// and a time only; a revert that was refused writes nothing; and a funnel that cannot be written never fails
// the revert the merchant asked for.
import { describe, expect, it } from 'vitest';
import { withRollbackRecorded } from '../../src/compose/funnel-hooks.ts';
import { createFixedClock } from '../../src/kernel/clock.ts';
import type { CompatVersions, RevertOutcome } from '../../src/modules/compat/index.ts';
import type { FunnelEvent, FunnelRecorder } from '../../src/modules/metrics/index.ts';

const STORE = '11111111-1111-4111-8111-111111111111';
const VERSION = '22222222-2222-4222-8222-222222222222';
const clock = createFixedClock('2030-01-01T00:00:00.000Z');

function studioReverting(outcome: RevertOutcome): { readonly versions: CompatVersions } {
  return { versions: { list: () => Promise.resolve([]), head: () => Promise.resolve(undefined), publish: () => Promise.reject(new Error('not asked')), revertTo: () => Promise.resolve(outcome) } };
}

function recorder(fails = false): { readonly funnel: FunnelRecorder; readonly written: FunnelEvent[] } {
  const written: FunnelEvent[] = [];
  return {
    written,
    funnel: {
      record(event) {
        if (fails) return Promise.reject(new Error('funnel down'));
        written.push(event);
        return Promise.resolve();
      },
    },
  };
}

describe('rollback_used', () => {
  it('is written after a revert that took, with the store and the version and nothing else', async () => {
    const { funnel, written } = recorder();
    const studio = withRollbackRecorded(studioReverting({ ok: true, versionId: VERSION }), funnel, clock);
    expect(await studio.versions.revertTo(STORE, VERSION)).toEqual({ ok: true, versionId: VERSION });
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({ kind: 'rollback_used', storeRef: STORE, subjectId: VERSION, at: clock.now() });
    expect(Object.keys(written[0] ?? {}).toSorted()).toEqual(['at', 'id', 'kind', 'storeRef', 'subjectId']);
  });

  it('is not written for a revert that was refused', async () => {
    const { funnel, written } = recorder();
    const studio = withRollbackRecorded(studioReverting({ ok: false, reason: 'not_found' }), funnel, clock);
    expect(await studio.versions.revertTo(STORE, VERSION)).toEqual({ ok: false, reason: 'not_found' });
    expect(written).toEqual([]);
  });

  it('never fails the revert when the funnel cannot be written', async () => {
    const { funnel } = recorder(true);
    const studio = withRollbackRecorded(studioReverting({ ok: true, versionId: VERSION }), funnel, clock);
    await expect(studio.versions.revertTo(STORE, VERSION)).resolves.toEqual({ ok: true, versionId: VERSION });
  });
});
