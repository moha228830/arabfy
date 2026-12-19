// Publishing and rolling back a theme version (spec 11.4). One transaction
// under a row lock on the store's theme state: the version that is published
// is superseded, then the new one published. Rollback is publishing a
// superseded version. The database refuses a version that did not pass the
// gate on its own (THM-3); the checks here give the caller a reason instead of
// a constraint error, and the re-check (b2, b3, b6 on today's contract and
// data) is a function passed in.
import type { GateProblem } from '../domain/gate-types.ts';
import type { Recheck, RecheckResult, RecheckTarget, ThemePublishStore, VersionStatus } from './publish-ports.ts';

export type { Recheck, RecheckResult, RecheckTarget, ThemePublishStore, VersionStatus };

export type PublishResult =
  | {
      readonly ok: true;
      readonly versionId: string;
      /** The version that was published until now, if there was one. */
      readonly supersededId: string | undefined;
      /** The version was already the published one: nothing changed. */
      readonly alreadyPublished: boolean;
    }
  | { readonly ok: false; readonly reason: 'not_found' }
  | { readonly ok: false; readonly reason: 'not_publishable'; readonly status: VersionStatus }
  | { readonly ok: false; readonly reason: 'recheck_failed'; readonly problems: readonly GateProblem[] }
  | { readonly ok: false; readonly reason: 'conflict' };

export interface ThemePublisher {
  /** Publishes a `passed` version, or a `superseded` one (a rollback). */
  publish(storeId: string, versionId: string): Promise<PublishResult>;
  /** Makes a `superseded` version the published one again. */
  rollback(storeId: string, versionId: string): Promise<PublishResult>;
}

export interface ThemePublisherDeps {
  readonly store: ThemePublishStore;
  readonly recheck: Recheck;
}

/** Thrown inside the transaction to roll it back, caught right outside it. */
class Conflict extends Error {}

function publishable(status: VersionStatus): boolean {
  return status === 'passed' || status === 'superseded';
}

export function createThemePublisher(deps: ThemePublisherDeps): ThemePublisher {
  const { store, recheck } = deps;

  async function publishFrom(
    storeId: string,
    versionId: string,
    accepts: (status: VersionStatus) => boolean,
  ): Promise<PublishResult> {
    // Look first, outside the lock: a refusal needs neither the lock nor the re-check.
    const first = await store.inTransaction(storeId, (tx) => tx.version(versionId));
    if (first === undefined) return { ok: false, reason: 'not_found' };
    if (first.status === 'published' && accepts('published')) {
      return { ok: true, versionId, supersededId: undefined, alreadyPublished: true };
    }
    if (!accepts(first.status)) return { ok: false, reason: 'not_publishable', status: first.status };

    // The re-check can take seconds (it renders pages): never while holding the lock.
    const verdict = await recheck({ storeId, versionId, contractVersion: first.contractVersion });
    if (!verdict.passed) return { ok: false, reason: 'recheck_failed', problems: verdict.problems };

    try {
      return await store.inTransaction(storeId, async (tx): Promise<PublishResult> => {
        await tx.lockThemeState();
        // The world may have moved while the re-check ran; decide again under the lock.
        const current = await tx.version(versionId);
        if (current === undefined) return { ok: false, reason: 'not_found' };
        if (current.status === 'published' && accepts('published')) {
          return { ok: true, versionId, supersededId: undefined, alreadyPublished: true };
        }
        if (!accepts(current.status)) return { ok: false, reason: 'not_publishable', status: current.status };

        const live = await tx.published();
        if (live !== undefined && !(await tx.transition(live.id, 'published', 'superseded'))) throw new Conflict();
        if (!(await tx.transition(versionId, current.status, 'published'))) throw new Conflict();
        return { ok: true, versionId, supersededId: live?.id, alreadyPublished: false };
      });
    } catch (error) {
      if (error instanceof Conflict) return { ok: false, reason: 'conflict' };
      throw error;
    }
  }

  return {
    publish: (storeId, versionId) => publishFrom(storeId, versionId, (status) => publishable(status) || status === 'published'),
    rollback: (storeId, versionId) => publishFrom(storeId, versionId, (status) => status === 'superseded'),
  };
}
