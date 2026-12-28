// How the framework talks to a pixel app (spec 18.16). An ID needs no provider to be asked, nothing is received and nothing
// is left open: the browser loads the provider's tag, and Meta's server event is a job of the base.
import type { KindAdapter } from '../modules/apps/index.ts';

export function createTrackingKind(): KindAdapter {
  return {
    kind: 'tracking',
    verify: () => Promise.resolve({ ok: true }),
    read: () => Promise.resolve(undefined),
    apply: () => Promise.resolve(),
    hasOpenWork: () => Promise.resolve(false),
  };
}
