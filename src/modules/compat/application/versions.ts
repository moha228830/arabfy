// The version list, the way back and publishing (spec 11.4, 12.2 rule 8, 13.3). A result of a
// build is a draft first; «نشر» makes the newest passed version the live one, and «الرجوع»
// saves an earlier version's files as a new version, so nothing is ever erased (the page says so).
import type { Principal } from '../../../kernel/actor.ts';
import { storeOrigin } from '../../../kernel/http/urls.ts';
import type { StoreSummary } from '../../stores/index.ts';
import * as words from '../domain/studio-messages.ts';
import type { CompatDeps } from './deps.ts';
import { bodyOf, stringField } from './input.ts';
import { Refusal } from './refusal.ts';
import { actorOf, studioOf, summaryOf } from './studio-access.ts';

const MAX_LABEL = 120;
const SAVED_LABEL = 'نسخة محفوظة';

export interface VersionView {
  readonly id: string;
  readonly label: string;
  readonly at: number;
  readonly changed: number;
}

export async function listVersions(deps: CompatDeps, principal: Principal, rawId: string): Promise<{ versions: VersionView[] }> {
  const actor = await actorOf(deps, principal, rawId);
  const rows = await studioOf(deps).versions.list(actor.storeId);
  return {
    versions: rows.map((row) => ({
      id: row.id,
      label: (row.label ?? SAVED_LABEL).slice(0, MAX_LABEL),
      at: row.at.getTime(),
      changed: Math.max(1, row.changedFiles ?? 1),
    })),
  };
}

export async function revertVersion(deps: CompatDeps, principal: Principal, rawId: string, raw: unknown): Promise<{ version: { id: string } }> {
  const actor = await actorOf(deps, principal, rawId);
  const studio = studioOf(deps);
  const versionId = stringField(bodyOf(raw), 'versionId')?.trim() ?? '';
  if (versionId === '') throw new Refusal(400, words.VERSION_MISSING);
  const rows = await studio.versions.list(actor.storeId);
  if (!rows.some((row) => row.id === versionId)) throw new Refusal(404, words.VERSION_NOT_FOUND);
  const reverted = await studio.versions.revertTo(actor.storeId, versionId);
  if (!reverted.ok) throw new Refusal(reverted.reason === 'not_found' ? 404 : 409, reverted.reason === 'not_found' ? words.VERSION_NOT_FOUND : words.PUBLISH_RECHECK);
  return { version: { id: reverted.versionId } };
}

/** What «انشر» answers: the address, and the store's standing, so the page does not say "live" of a store the platform has not approved yet. */
export interface PublishAnswer {
  readonly liveUrl: string;
  readonly storeStatus: StoreSummary['status'];
}

export async function publishDraft(deps: CompatDeps, principal: Principal, rawId: string): Promise<PublishAnswer> {
  const actor = await actorOf(deps, principal, rawId);
  if (actor.kind !== 'owner') throw new Refusal(403, 'هذا الإجراء لصاحب المتجر وحده.');
  const studio = studioOf(deps);
  const [draft] = await studio.versions.list(actor.storeId);
  if (draft === undefined) throw new Refusal(409, words.PUBLISH_NOTHING);
  const store = await summaryOf(deps, principal, actor.storeId);
  if (draft.status === 'published') return { liveUrl: storeOrigin(deps.urls, store.subdomain), storeStatus: store.status };
  const outcome = await studio.versions.publish(actor.storeId, draft.id);
  if (!outcome.ok) {
    const refusal = {
      not_found: [404, words.VERSION_NOT_FOUND],
      not_publishable: [409, words.VERSION_NOT_PUBLISHABLE],
      recheck_failed: [409, words.PUBLISH_RECHECK],
      conflict: [409, words.PUBLISH_CONFLICT],
    } as const;
    const [status, message] = refusal[outcome.reason];
    throw new Refusal(status, message);
  }
  return { liveUrl: storeOrigin(deps.urls, store.subdomain), storeStatus: store.status };
}
