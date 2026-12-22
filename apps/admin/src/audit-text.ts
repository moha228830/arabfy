// The audit log in plain words (spec 13.5): every action type has a sentence in the catalogue (strings.ts, both
// languages), and the screen shows that sentence with the store's name linked. The technical action (a store line's
// name, or the `METHOD /route` the HTTP edge wrote) is never part of the sentence; the screen keeps it in a details row.
import { named, t, type Lang } from './i18n.ts';
import type { Key } from './strings.ts';

export interface AuditLine {
  readonly action: string;
  readonly actorKind: string | null | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

/** Sentences whose action is named exactly: the store's own lines and the admin's and account's routes. */
const EXACT = {
  'store.created': 'audit.s.store.created',
  'store.approved': 'audit.s.store.approved',
  'store.suspended': 'audit.s.store.suspended',
  'store.unsuspended': 'audit.s.store.unsuspended',
  'store.closed': 'audit.s.store.closed',
  'store.reopened': 'audit.s.store.reopened',
  'store.deleted': 'audit.s.store.deleted',
  'store.renamed': 'audit.s.store.renamed',
  'store.profile_changed': 'audit.s.store.profile_changed',
  'store.subdomain_changed': 'audit.s.store.subdomain_changed',
  'store.starred': 'audit.s.store.starred',
  'member.invited': 'audit.s.member.invited',
  'member.removed': 'audit.s.member.removed',
  'member.groups_changed': 'audit.s.member.groups_changed',
  'admin.entry.started': 'audit.s.admin.entry.started',
  'admin.entry.ended': 'audit.s.admin.entry.ended',
  'plan.changed': 'audit.s.plan.changed',
  'customer.erased': 'audit.s.customer.erased',
  'PUT /v1/admin/cap': 'audit.s.admin.cap',
  'POST /v1/admin/allowlist': 'audit.s.admin.allow',
  'POST /v1/admin/allowlist/remove': 'audit.s.admin.disallow',
  'PUT /v1/admin/signup-mode': 'audit.s.admin.mode',
  'POST /v1/admin/requests/:requestId/status': 'audit.s.admin.request',
  'PUT /v1/admin/account-plan': 'audit.s.admin.plan',
  'POST /v1/admin/logout': 'audit.s.admin.logout',
  'POST /v1/admin/stores/:storeId/approve': 'audit.s.admin.approve',
  'POST /v1/admin/stores/:storeId/suspend': 'audit.s.admin.suspend',
  'POST /v1/admin/stores/:storeId/reinstate': 'audit.s.admin.reinstate',
  'POST /v1/admin/stores/:storeId/enter': 'audit.s.admin.enter',
  'POST /v1/admin/stores/:storeId/leave': 'audit.s.admin.leave',
  'POST /v1/account/password': 'audit.s.account.password',
  'POST /v1/account/logout': 'audit.s.account.logout',
  'POST /v1/account/recovery-codes': 'audit.s.account.codes',
  'POST /v1/account/email/verify': 'audit.s.account.email',
  'POST /v1/invites/preview': 'audit.s.invite.preview',
  'POST /v1/invites/accept': 'audit.s.invite.accept',
  'DELETE /v1/impersonation': 'audit.s.admin.leave',
} as const satisfies Readonly<Record<string, Key>>;

/** What the action filter offers: the lines that stand for something an admin or a merchant decided (the edge's refused attempts are left to the details). */
export const AUDIT_ACTIONS: readonly string[] = Object.keys(EXACT).filter((action) => !action.startsWith('POST /v1/admin/stores/') && !action.startsWith('POST /v1/account/'));

const NOUNS = ['products', 'collections', 'coupons', 'delivery-zones', 'orders', 'settings', 'checkout-settings', 'media', 'members', 'policies', 'blocklist', 'inventory', 'content', 'catalog', 'theme-editor', 'themes'] as const;
const ROUTE = /^(POST|PUT|PATCH|DELETE) \/v1\/stores\/:storeId\/([a-z-]+)(.*)$/u;
const ANY_ROUTE = /^(POST|PUT|PATCH|DELETE) (\/[^\s]*)$/u;
const MARK = '\u0001';
const GAP = /\{([a-zA-Z]+)\}/gu;

const isExact = (action: string): action is keyof typeof EXACT => Object.hasOwn(EXACT, action);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

function nounKey(resource: string): Key {
  const found = NOUNS.find((noun) => noun === resource);
  return found === undefined ? 'audit.n.other' : (`audit.n.${found}` as const);
}

function verbOf(method: string, rest: string): Key {
  if (method === 'DELETE') return 'audit.v.delete';
  // An action on a thing that exists (an order's confirm, a product's publish) is a change; a bare POST makes one.
  return method === 'POST' && rest === '' ? 'audit.v.add' : 'audit.v.change';
}

/** The words of a path that name a thing: no version, no surface, no placeholder («/api/projects/:id/attachments» is «projects attachments»). */
function targetOf(path: string): string {
  return path
    .split('/')
    .filter((part) => part !== '' && !part.startsWith(':') && part !== 'v1' && part !== 'api')
    .join(' ');
}

function actorWord(lang: Lang, actorKind: string | null | undefined): string {
  return actorKind === null || actorKind === undefined ? t(lang, 'actor.account') : named(lang, 'actor.', actorKind);
}

/** The words for one line, with the gaps a sentence may have. */
function parts(lang: Lang, line: AuditLine): { key: Key; gaps: Record<string, string> } {
  const gaps: Record<string, string> = { actor: actorWord(lang, line.actorKind) };
  if (isExact(line.action)) {
    gaps.from = named(lang, 'plan.', textOf(line.details?.from));
    gaps.to = named(lang, 'plan.', textOf(line.details?.to));
    return { key: EXACT[line.action], gaps };
  }
  if (line.action.startsWith('TOOL ')) return { key: 'audit.s.tool', gaps };
  const route = ROUTE.exec(line.action);
  if (route !== null) {
    gaps.verb = t(lang, verbOf(route[1] ?? '', route[3] ?? ''));
    const known = NOUNS.some((noun) => noun === route[2]);
    gaps.what = known ? t(lang, nounKey(route[2] ?? '')) : (route[2] ?? '');
    return { key: known ? 'audit.s.route' : 'audit.s.route.named', gaps };
  }
  // Any other route: the verb its method stands for and the words of its path («projects attachments»), so the line says what was done and to what.
  const other = ANY_ROUTE.exec(line.action);
  const target = other === null ? '' : targetOf(other[2] ?? '');
  if (other !== null && target !== '') {
    gaps.verb = t(lang, verbOf(other[1] ?? '', /\/:[A-Za-z]+/u.test(other[2] ?? '') ? '/x' : ''));
    gaps.what = target;
    return { key: line.action.includes('/v1/stores/') ? 'audit.s.other.target.store' : 'audit.s.other.target', gaps };
  }
  return { key: line.action.includes('/v1/stores/') ? 'audit.s.other.store' : 'audit.s.other', gaps };
}

export interface AuditSentence {
  /** The sentence up to where the store's name goes. */
  readonly before: string;
  /** The sentence after it. Empty when the sentence names no store. */
  readonly after: string;
  /** True when the store's name sits between `before` and `after` (the screen links it). */
  readonly linked: boolean;
}

/** The sentence of a line. `storeName` is the store the line belongs to; none for a line of the platform. */
export function auditSentence(lang: Lang, line: AuditLine, storeName: string | null | undefined): AuditSentence {
  const { key, gaps } = parts(lang, line);
  const text = t(lang, key, { ...gaps, store: MARK });
  const at = text.indexOf(MARK);
  if (at === -1) return { before: text, after: '', linked: false };
  if (storeName === null || storeName === undefined || storeName === '') return { before: text.replace(MARK, t(lang, 'audit.aStore')), after: '', linked: false };
  return { before: text.slice(0, at), after: text.slice(at + MARK.length), linked: true };
}

/** A short name for an action in the filter: its sentence with the store left as an ellipsis. */
export function actionLabel(lang: Lang, action: string): string {
  const { key, gaps } = parts(lang, { action, actorKind: undefined });
  const raw = t(lang, key, { ...gaps, actor: '', store: '…', from: '…', to: '…' });
  return raw.replaceAll(GAP, '…').trim();
}
