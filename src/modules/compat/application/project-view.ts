// A store as the page's «project» (spec 13.2): the fields its cards and menus
// read, in nobel's words for a project's state. Nothing here is invented that
// the store does not know: there is no publish time, no hosting plan and no
// build state until the milestones that own them.
import { storeOrigin, type UrlConfig } from '../../../kernel/http/urls.ts';
import type { StoreSummary } from '../../stores/index.ts';

export interface ProjectView {
  readonly projectId: string;
  readonly name: string;
  readonly state: 'new' | 'running' | 'paused' | 'archived';
  readonly stateLabel: string;
  readonly starred: boolean;
  readonly slug: string;
  readonly createdAt: number;
  readonly changedAt: number;
  readonly lastActiveAt: number;
  /** nobel's default stack: the page draws a card's glyph from it, and a store has no other. */
  readonly stackId: 'next-sqlite';
  readonly publish: 'never';
  readonly domainEligible: false;
  /** Only while the store is visible to the public. */
  readonly liveUrl?: string;
  /** The model tier the store picked, once the studio is on. */
  readonly tierId?: string;
}

interface Look {
  readonly state: ProjectView['state'];
  readonly label: string;
}

/** nobel's own labels (`projectStateLabel`): a store waiting for review reads as not built yet. */
function lookOf(status: StoreSummary['status']): Look {
  switch (status) {
    case 'pending_review':
      return { state: 'new', label: 'لم يُبنَ بعد' };
    case 'active':
      return { state: 'running', label: 'مبنيّ' };
    case 'suspended':
      return { state: 'paused', label: 'موقوف مؤقّتًا' };
    case 'closed':
    case 'deleted':
    default:
      return { state: 'archived', label: 'مؤرشف' };
  }
}

export function projectOf(store: StoreSummary, urls: UrlConfig): ProjectView {
  const look = lookOf(store.status);
  const at = store.createdAt.getTime();
  return {
    projectId: store.id,
    name: store.name,
    state: look.state,
    stateLabel: look.label,
    starred: store.starred,
    slug: store.subdomain,
    createdAt: at,
    changedAt: at,
    lastActiveAt: at,
    stackId: 'next-sqlite',
    publish: 'never',
    domainEligible: false,
    ...(store.status === 'active' ? { liveUrl: storeOrigin(urls, store.subdomain) } : {}),
  };
}
